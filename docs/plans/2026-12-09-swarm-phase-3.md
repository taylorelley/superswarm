# Swarm Phase 3 — Remote Nodes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superagent:subagent-driven-development (recommended) or superagent:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let other machines the user controls work for a broker as
**remote nodes**. `superswarm invite` starts a TLS listener and prints a
one-line `join` command with a signed, expiring join token. `superswarm
join` on the remote machine checks it is ready, pins the broker's
certificate, trades the token for a node credential, and then leases jobs,
clones, and pushes results over HTTPS. The broker only accepts a push for a
lease the node still holds, and only to that job's ref, so a node cut off
mid-job cannot land stale work. `superswarm nodes revoke` shuts a node out
at once.

**Architecture:** Phase 3 adds `swarm/remote/` beside the phase 1–2 code and
reuses the node daemon, job runner and workspace unchanged in shape. The
broker gets a second server, HTTPS only, that starts at the first invite and
serves two things: the node protocol under `/node/v1/` (join, register,
lease, heartbeat, complete, fail — the same calls the local client makes
in-process) and git smart-HTTP under `/git/`, by running `git http-backend`
against the exchange repo. Fetches go to `/git/exchange.git`; a push goes to
`/git/push/<job>/<epoch>/exchange.git`, which the broker checks against the
lease before git runs, and a `pre-receive` hook limits it to that job's
upload ref. A node never writes a result ref: the broker creates it when it
accepts the result, inside the transaction that checks the lease. Trust: a self-signed certificate whose fingerprint travels in
the join token and is pinned by the node; join tokens signed with a broker
secret, with uses counted in the database; per-node credentials stored as
hashes; a protocol version on every request. The remote node is the phase 1
daemon with a remote client and an HTTPS workspace. Schema v3 adds the
`invites` table and `nodes.joined_at`.

**Tech Stack:** as phases 1–2. JavaScript ES modules with JSDoc and
`// @ts-check`, no build step, Node ≥ 22.13 built-ins only (`node:https`,
`node:tls`, `node:crypto`, `node:sqlite`, `node:test`), git ≥ 2.38 (with
`git http-backend`), and `openssl` on the broker's machine to make its
certificate.

**Spec:** `docs/specs/2026-12-09-superswarm-design.md` (accepted; decisions in §16; security in §10, onboarding in §13, failure modes in §14, phase 3 in §15)

## Global Constraints

- Everything in phases 1 and 2's Global Constraints still holds: Node ≥ 22.13, zero runtime dependencies, `// @ts-check` ES modules with JSDoc, Prettier and ESLint clean, `node:test` suites, `core/` host-neutral, internal superagent names unchanged, the swarm never writes the user's repository except `swarm/<run>` and `swarm-stack/<run>/*`, and it never pushes.
- **Loopback until invited.** The admin API stays on 127.0.0.1 with its bearer token. Only `superswarm invite` opens the node listener, on the host and port it names, and only over TLS. There is no plain-HTTP fallback.
- **Nodes are machines the user controls** (decision 6). The controls protect against network attackers, leaked tokens or credentials, and agents pushing where they should not; not against a hostile node operator. What a node reports never decides a merge on its own: the merge queue on the broker re-runs scope and checks, as in phase 1.
- Trust material, all under `.swarm/` with secrets at mode 0600: `secret` (HMAC key for join tokens), `tls/cert.pem`, `tls/key.pem`, `tls/hosts.json`; `remote.json` (`{ host, port }` the listener uses); `hooks/pre-receive`. On a node: `<home>/enrollments/<key>.json` and `<key>.cert.pem` (0600), and the credential in its partial-clone cache's git config (0600).
- Join token: `base64url(JSON { v: 1, id, url, fp, exp }) + "." + base64url(HMAC-SHA256(secret, first part))`. `fp` is the certificate's SHA-256 fingerprint in Node's `AA:BB:…` form. Uses are counted by the broker in `invites`, not trusted from the token.
- Node credential: 32 random bytes, base64url, sent as `Authorization: Bearer <nodeId>.<credential>`; the broker keeps only its SHA-256 hex digest in `nodes.credential_hash` (a column phase 1 reserved). Revoking clears it.
- Wire protocol version 1, in the `x-superswarm-protocol` header of every node request except `GET /node/v1/hello`. A mismatch gets `426` with the command that runs the broker's version.
- Git paths: `/git/exchange.git/{info/refs?service=git-upload-pack, git-upload-pack}` only; `/git/push/<job>/<epoch>/exchange.git/{info/refs?service=git-receive-pack, git-receive-pack}` only. Anything else is 404. A job's result ref is phase 1's `refs/swarm/<run>/j/<job>/<epoch>`; a remote node pushes to the job's upload ref, `refs/swarm/<run>/in/<job>/<epoch>`, which is scratch.
- `/swarm` never makes a join token (its output enters the agent session); the human runs `superswarm invite` in a terminal.
- Phase 3 scope: no `--daemon` service units, no hardware-specific model routing, no pre-warmed worktrees (all phase 4). OpenCode only.

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Protocol constants and join tokens | implementer | — | 2, 4, 6 | — |
| 2 — Broker certificate | implementer | — | 1, 4, 6 | — |
| 3 — Schema v3: invites, enrollment, revoke | implementer | 1 | 4, 6 | `swarm/scheduler.js` |
| 4 — Git smart-HTTP bridge and ref hook | implementer | — | 1, 2, 3, 6 | — |
| 5 — Node server and pinned client | implementer | 1, 2, 3, 4 | 6 | `tests/swarm/helpers/remote-broker.mjs` |
| 6 — HTTPS workspaces | implementer | — | 1, 2, 3, 4, 5 | `swarm/node/workspace.js` |
| 7 — The remote node: join and run | implementer | 5, 6 | — | — |
| 8 — Broker: invite, listener, nodes, revoke | implementer | 2, 3, 5, 7 | 9 | `swarm/broker/broker.js`, `swarm/broker/http.js` |
| 9 — Node list, status names, doctor | implementer | 7 | 8 | `swarm/render.js`, `swarm/doctor.js` |
| 10 — CLI: invite, nodes, join, node | implementer | 8, 9 | — | `swarm/cli-main.js` |
| 11 — End-to-end: three nodes, a partition, a broker crash | implementer | 10 | 12 | — |
| 12 — `/swarm`, skill, docs and spec | implementer | 10 | 11 | `docs/swarm.md`, the spec, `README.md` |
| 13 — Verification on real machines | implementer | 11, 12 | — | `docs/swarm.md` §Verified |

Waves: **W1** 1, 2, 4, 6 · **W2** 3 · **W3** 5 · **W4** 7 · **W5** 8, 9 · **W6** 10 · **W7** 11, 12 · **W8** 13.

Task 13 needs a broker machine and two other Linux or macOS machines on one
network, each with Node 22.13+, git 2.38+ and OpenCode 2 with a working
model provider. If they are not available, stop at Task 13 and report it;
don't fake it.

**Modified files.** Several tasks change phase 1–2 files. Small changes are
given as numbered `Replace: … with: …` pairs: each `Replace` text occurs
exactly once in the file at that point, and the pairs apply in order.
Files that change throughout are given whole (`Replace the whole of …`).

---

### Task 1: Protocol constants and join tokens

**Files:**
- Create: `swarm/remote/protocol.js`
- Create: `swarm/remote/tokens.js`
- Test: `tests/swarm/remote-tokens.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces, used by Tasks 3, 5, 7, 8, 9 and 10:
  - `swarm/remote/protocol.js`: `PROTOCOL` (1), `PROTOCOL_HEADER` (`'x-superswarm-protocol'`), `DEFAULT_PORT` (7420), `upgradeCommand(version) → string`.
  - `swarm/remote/tokens.js`:
    - `ensureSecret(swarmDir) → string`: `.swarm/secret`, 64 hex characters, made once with mode 0600.
    - `signToken(secret, payload) → string` for a `{ v: 1, id, url, fp, exp }` payload.
    - `readToken(token) → payload`: no verification (a node reads the broker URL and fingerprint from it); throws `not a superswarm join token` on anything malformed or not `v: 1`.
    - `verifyToken(secret, token, now) → payload`: throws (status 401) `not issued by this broker` or `has expired`.
    - `newCredential() → string` (43 base64url characters) and `hashCredential(credential) → string` (SHA-256 hex).

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/remote-tokens.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  signToken,
  verifyToken,
  readToken,
  ensureSecret,
  newCredential,
  hashCredential,
} from '../../swarm/remote/tokens.js';
import { PROTOCOL, upgradeCommand } from '../../swarm/remote/protocol.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const PAYLOAD = { v: 1, id: 'inv_1', url: 'https://h:1', fp: 'AA:BB', exp: 2000 };

test('a join token verifies only with its secret and only before it expires', () => {
  const token = signToken('s1', PAYLOAD);
  assert.deepEqual(verifyToken('s1', token, 1000), PAYLOAD);
  assert.throws(() => verifyToken('s2', token, 1000), /not issued by this broker/);
  assert.throws(() => verifyToken('s1', token, 2000), /expired/);
  const forged = Buffer.from(JSON.stringify({ ...PAYLOAD, exp: 9e15 })).toString('base64url');
  assert.throws(() => verifyToken('s1', `${forged}.${token.split('.')[1]}`, 1000), /not issued/);
  assert.throws(() => verifyToken('s1', `${token}x`, 1000), /not issued/);
  try {
    verifyToken('s2', token, 1000);
  } catch (error) {
    assert.equal(error.status, 401);
  }
});

test('anyone can read a token, so a node can find its broker', () => {
  assert.deepEqual(readToken(` ${signToken('s', PAYLOAD)}\n`), PAYLOAD);
  for (const bad of ['nonsense', 'a.b.c', `${Buffer.from('{').toString('base64url')}.x`]) {
    assert.throws(() => readToken(bad), /not a superswarm join token/);
  }
  const v2 = signToken('s', { ...PAYLOAD, v: 2 });
  assert.throws(() => readToken(v2), /newer superswarm/);
});

test('the broker secret is made once, private', () => {
  const dir = tmpDir('swarm-secret');
  const a = ensureSecret(dir);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(ensureSecret(dir), a);
  assert.equal(fs.statSync(path.join(dir, 'secret')).mode & 0o777, 0o600);
});

test('credentials are random and stored as a hash', () => {
  const a = newCredential();
  assert.notEqual(a, newCredential());
  assert.match(a, /^[\w-]{43}$/);
  assert.match(hashCredential(a), /^[0-9a-f]{64}$/);
  assert.equal(hashCredential(a), hashCredential(a));
});

test('the upgrade command names the broker version', () => {
  assert.equal(PROTOCOL, 1);
  assert.equal(upgradeCommand('2026.12.3'), 'npx github:taylorelley/superswarm#v2026.12.3 node');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/remote-tokens.test.mjs`
Expected: FAIL. `swarm/remote/tokens.js` does not exist.

- [ ] **Step 3: Implement**

Create `swarm/remote/protocol.js`:

```js
// @ts-check
/**
 * The broker–node wire protocol's version. A node sends it on every request
 * in the `x-superswarm-protocol` header; a broker answers a different one
 * with 426 and the command that installs a matching superswarm.
 */
export const PROTOCOL = 1;
export const PROTOCOL_HEADER = 'x-superswarm-protocol';
/** The port `superswarm invite` binds when none is given. */
export const DEFAULT_PORT = 7420;

/** The command that runs a node on superswarm `version`. @param {string} version */
export const upgradeCommand = (version) => `npx github:taylorelley/superswarm#v${version} node`;
```

Create `swarm/remote/tokens.js`:

```js
// @ts-check
/**
 * Join tokens: `<payload>.<signature>`, both base64url. The payload is JSON
 * ({ v, id, url, fp, exp }); the signature is HMAC-SHA256 over the encoded
 * payload with the broker's secret (`.swarm/secret`). How many times a token
 * may be used is kept by the broker (the `invites` table), not in the token.
 * Node credentials are random and stored only as a SHA-256 hash.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** @typedef {{ v: 1, id: string, url: string, fp: string, exp: number }} TokenPayload */

/** The broker's signing secret, made on first use. @param {string} swarmDir */
export const ensureSecret = (swarmDir) => {
  const file = path.join(swarmDir, 'secret');
  if (!fs.existsSync(file)) {
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (/** @type {any} */ (error).code !== 'EEXIST') throw error;
    }
  }
  return fs.readFileSync(file, 'utf8').trim();
};

/** @param {string} secret @param {string} body */
const sign = (secret, body) => crypto.createHmac('sha256', secret).update(body).digest('base64url');

/** @param {string} secret @param {TokenPayload} payload */
export const signToken = (secret, payload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(secret, body)}`;
};

/**
 * The payload, unverified: what a node reads to find the broker and its
 * fingerprint. Throws on a malformed token.
 * @param {string} token @returns {TokenPayload}
 */
export const readToken = (token) => {
  const [body, mac, extra] = String(token).trim().split('.');
  if (!body || !mac || extra !== undefined) throw new Error('that is not a superswarm join token');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new Error('that is not a superswarm join token');
  }
  if (payload?.v !== 1 || typeof payload.url !== 'string' || typeof payload.fp !== 'string')
    throw new Error('that is not a superswarm join token (or it is from a newer superswarm)');
  return payload;
};

/**
 * The payload if `token` was signed with `secret` and has not expired.
 * @param {string} secret @param {string} token @param {number} now @returns {TokenPayload}
 */
export const verifyToken = (secret, token, now) => {
  const payload = readToken(token);
  const [body, mac] = String(token).trim().split('.');
  const want = Buffer.from(sign(secret, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got))
    throw Object.assign(new Error('the join token was not issued by this broker'), { status: 401 });
  if (!(payload.exp > now))
    throw Object.assign(new Error('the join token has expired; ask for a new invite'), {
      status: 401,
    });
  return payload;
};

export const newCredential = () => crypto.randomBytes(32).toString('base64url');
export const hashCredential = (/** @type {string} */ credential) =>
  crypto.createHash('sha256').update(credential).digest('hex');
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/swarm/remote-tokens.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/remote/protocol.js swarm/remote/tokens.js tests/swarm/remote-tokens.test.mjs
git commit -m "feat(swarm): add join tokens and the node protocol version"
```

---

### Task 2: Broker certificate

**Files:**
- Create: `swarm/remote/tls.js`
- Test: `tests/swarm/remote-tls.test.mjs`

**Interfaces:**
- Consumes: `openssl` on `PATH`.
- Produces, used by Tasks 5, 8 and 9:
  - `ensureCert(swarmDir, hosts) → { cert, key, fingerprint, hosts, created }`: the self-signed P-256 certificate in `.swarm/tls/`, valid 10 years, whose subject alternative names are `127.0.0.1`, `localhost`, every host asked for before, and `hosts`. It is reused while it names every host in `hosts`; otherwise it is made again (a new fingerprint). The key file is mode 0600.
  - `fingerprintOf(certPem) → string` (`AA:BB:…`, SHA-256).
  - `hasOpenssl() → boolean`.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/remote-tls.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureCert, fingerprintOf, hasOpenssl } from '../../swarm/remote/tls.js';
import { tmpDir } from './helpers/git-fixture.mjs';

test('the certificate is made once and reused while it names the host', () => {
  assert.equal(hasOpenssl(), true);
  const dir = tmpDir('swarm-tls');
  const first = ensureCert(dir, ['127.0.0.1']);
  assert.equal(first.created, true);
  assert.match(first.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(first.fingerprint, fingerprintOf(first.cert));
  assert.equal(fs.statSync(path.join(dir, 'tls', 'key.pem')).mode & 0o777, 0o600);
  const again = ensureCert(dir, ['localhost']);
  assert.equal(again.created, false);
  assert.equal(again.fingerprint, first.fingerprint);
});

test('a new host means a new certificate that still names the old ones', () => {
  const dir = tmpDir('swarm-tls');
  const first = ensureCert(dir, ['127.0.0.1']);
  const moved = ensureCert(dir, ['10.1.2.3', 'build-box.local']);
  assert.equal(moved.created, true);
  assert.notEqual(moved.fingerprint, first.fingerprint);
  const names = new crypto.X509Certificate(moved.cert).subjectAltName;
  for (const want of [
    'IP Address:10.1.2.3',
    'IP Address:127.0.0.1',
    'DNS:build-box.local',
    'DNS:localhost',
  ]) {
    assert.ok(names.includes(want), `${want} in ${names}`);
  }
  assert.deepEqual(moved.hosts, ['127.0.0.1', 'localhost', '10.1.2.3', 'build-box.local']);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/remote-tls.test.mjs`
Expected: FAIL. `swarm/remote/tls.js` does not exist.

- [ ] **Step 3: Implement**

Create `swarm/remote/tls.js`:

```js
// @ts-check
/**
 * The broker's TLS certificate: self-signed, made once with openssl, kept in
 * `.swarm/tls/`. Nodes pin its SHA-256 fingerprint, which travels in the
 * join token, so no certificate authority is involved. The certificate
 * names every host an invite has used; a new host means a new certificate
 * (and a new fingerprint: nodes that joined before must join again).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

/** "AB:CD:…", the form Node's `cert.fingerprint256` uses. @param {string} certPem */
export const fingerprintOf = (certPem) => new crypto.X509Certificate(certPem).fingerprint256;

/** @param {string} host */
const sanEntry = (host) =>
  /^[\d.]+$/.test(host) || host.includes(':') ? `IP:${host}` : `DNS:${host}`;

/**
 * The certificate for `hosts`, made (or remade) if it does not name them all.
 * @param {string} swarmDir @param {string[]} hosts
 * @returns {{ cert: string, key: string, fingerprint: string, hosts: string[], created: boolean }}
 */
export const ensureCert = (swarmDir, hosts) => {
  const dir = path.join(swarmDir, 'tls');
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  const hostsFile = path.join(dir, 'hosts.json');
  /** @type {string[]} */
  let known = [];
  if (fs.existsSync(certFile) && fs.existsSync(keyFile) && fs.existsSync(hostsFile)) {
    known = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
    if (hosts.every((h) => known.includes(h))) {
      const cert = fs.readFileSync(certFile, 'utf8');
      return {
        cert,
        key: fs.readFileSync(keyFile, 'utf8'),
        fingerprint: fingerprintOf(cert),
        hosts: known,
        created: false,
      };
    }
  }
  const all = [...new Set(['127.0.0.1', 'localhost', ...known, ...hosts])];
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpKey = `${keyFile}.tmp-${process.pid}`;
  const tmpCert = `${certFile}.tmp-${process.pid}`;
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      tmpKey,
      '-out',
      tmpCert,
      '-days',
      '3650',
      '-subj',
      '/CN=superswarm broker',
      '-addext',
      `subjectAltName=${all.map(sanEntry).join(',')}`,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  fs.chmodSync(tmpKey, 0o600);
  fs.renameSync(tmpKey, keyFile);
  fs.renameSync(tmpCert, certFile);
  fs.writeFileSync(hostsFile, JSON.stringify(all));
  const cert = fs.readFileSync(certFile, 'utf8');
  return {
    cert,
    key: fs.readFileSync(keyFile, 'utf8'),
    fingerprint: fingerprintOf(cert),
    hosts: all,
    created: true,
  };
};

/** Whether openssl is on PATH (the broker needs it to make its certificate). */
export const hasOpenssl = () => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/swarm/remote-tls.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/remote/tls.js tests/swarm/remote-tls.test.mjs
git commit -m "feat(swarm): make and reuse the broker's self-signed certificate"
```

---

### Task 3: Schema v3: invites, enrollment, revoke

**Files:**
- Modify: `swarm/schema.js`
- Modify: `swarm/scheduler.js`
- Modify: `tests/swarm/store.test.mjs`
- Test: `tests/swarm/nodes.test.mjs`

**Interfaces:**
- Consumes: Task 1's `newCredential` and `hashCredential`; phase 1's `nodes` table (including its reserved `credential_hash` column), `infraRetry` and `registerNode`.
- Produces, used by Tasks 5 and 8:
  - `SCHEMA_VERSION` = 3. Migration 3 adds `nodes.joined_at` and the `invites` table (`id`, `expires_at`, `max_uses`, `used`, `created_at`).
  - Scheduler methods:
    - `createInvite({ ttlMs, uses }) → { id, expiresAt }`.
    - `enrollNode({ inviteId, name, maxAgentJobs, maxVerify, versions, replace? }) → { nodeId, credential, replaced }`: one transaction that checks the invite (unknown or expired → 401 `has expired`; used up → 401 `has been used up`), the name (`^[\w.-]{1,64}$`, 400; taken by a remote node that is not revoked → 409 naming `--replace`), counts the use and inserts a remote node (`is_local = 0`, `trusted_integrator = 0`) with the hashed credential. With `replace`, a remote node already holding the name is revoked in the same transaction, as `revokeNode` would, and its id is listed in `replaced`. This is how a node joins again after the broker's certificate changed.
    - `authenticateNode(authorizationHeader) → node row | null`: only `Bearer node_<hex>.<credential>` of a node that is not revoked, compared in constant time.
    - `revokeNode(idOrName) → { revoked: string[], requeued: number }`: marks remote nodes `REVOKED`, clears their credential hash, and sends each job they hold back to the queue through `infraRetry` (reason `node <name> was revoked`). Never touches the local node.
    - `listNodes() → node[]`: local node first, then by name, each with `leased` (jobs it holds) and parsed `versions`; a remote node not seen for a lease period is reported `OFFLINE`.
  - `complete(nodeId, jobId, epoch, result, publish?)`: `publish(job)`, when given, runs inside the transaction once the lease is confirmed and before anything is recorded; if it throws, nothing is recorded. Task 5 uses it to create the result ref.
  - `lease` records the node as seen before it checks capacity, so an idle node that keeps polling stays `ONLINE`.

- [ ] **Step 1: Write the failing tests**

Create `tests/swarm/nodes.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../../swarm/store.js';
import { createScheduler } from '../../swarm/scheduler.js';

const task = (n, writeGlobs) => ({
  n,
  title: `T${n}`,
  brief: `### Task ${n}: T${n}`,
  writeGlobs,
  readGlobs: [],
  verify: null,
  deps: [],
});

const setup = () => {
  const clock = { t: 1_000_000 };
  const store = openStore(':memory:');
  const scheduler = createScheduler({
    store,
    now: () => clock.t,
    leaseMs: 90_000,
    deadlinesMin: { IMPLEMENT: 45 },
    applyResult: () => {},
  });
  return { store, scheduler, clock };
};
const INFO = { maxAgentJobs: 2, maxVerify: 1, versions: { superswarm: 'x' } };

test('an invite enrolls as many nodes as it allows, then no more', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 2 });
  assert.equal(inv.expiresAt, 1_060_000);
  const a = scheduler.enrollNode({ inviteId: inv.id, name: 'a', ...INFO });
  assert.match(a.nodeId, /^node_[0-9a-f]{12}$/);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: inv.id, name: 'a', ...INFO }),
    /already joined/,
  );
  scheduler.enrollNode({ inviteId: inv.id, name: 'b', ...INFO });
  assert.throws(() => scheduler.enrollNode({ inviteId: inv.id, name: 'c', ...INFO }), /used up/);
  const late = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  clock.t += 60_000;
  assert.throws(() => scheduler.enrollNode({ inviteId: late.id, name: 'd', ...INFO }), /expired/);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: 'inv_nope', name: 'e', ...INFO }),
    /expired/,
  );
  const fresh = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  assert.throws(
    () => scheduler.enrollNode({ inviteId: fresh.id, name: 'no spaces', ...INFO }),
    /may use letters/,
  );
});

test('a credential authenticates its node and is stored only as a hash', () => {
  const { store, scheduler } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId, credential } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}`)?.name, 'box');
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}x`), null);
  assert.equal(scheduler.authenticateNode(`Bearer ${credential}`), null);
  assert.equal(scheduler.authenticateNode(undefined), null);
  const row = store.get('SELECT * FROM nodes WHERE id = ?', nodeId);
  assert.equal(row.credential_hash.includes(credential), false);
  assert.equal(row.is_local, 0);
  assert.equal(row.trusted_integrator, 0);
});

test('revoking a node shuts it out and requeues the jobs it holds', () => {
  const { store, scheduler } = setup();
  scheduler.createRun({
    runId: 'r1',
    planPath: 'docs/plan.md',
    plan: { title: 'Plan', tasks: [task(1, ['a.js'])] },
    baseSha: 'a'.repeat(40),
  });
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId, credential } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  const [job] = scheduler.lease(nodeId, 1);
  assert.equal(scheduler.listNodes().find((n) => n.id === nodeId).leased, 1);
  assert.deepEqual(scheduler.revokeNode('box'), { revoked: ['box'], requeued: 1 });
  assert.equal(scheduler.authenticateNode(`Bearer ${nodeId}.${credential}`), null);
  assert.equal(store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'READY');
  assert.equal(scheduler.listNodes().find((n) => n.id === nodeId).status, 'REVOKED');
  assert.deepEqual(scheduler.revokeNode('box'), { revoked: [], requeued: 0 });
  scheduler.registerNode({
    id: 'local',
    name: 'host',
    isLocal: true,
    maxAgentJobs: 1,
    maxVerify: 1,
    versions: {},
  });
  assert.deepEqual(
    scheduler.revokeNode('local'),
    { revoked: [], requeued: 0 },
    'the local node cannot be revoked',
  );
  const again = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  assert.ok(
    scheduler.enrollNode({ inviteId: again.id, name: 'box', ...INFO }),
    'a revoked name can join again',
  );
});

test('a remote node not heard from in a lease period is listed OFFLINE', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  scheduler.registerNode({
    id: 'local',
    name: 'host',
    isLocal: true,
    maxAgentJobs: 1,
    maxVerify: 1,
    versions: {},
  });
  assert.deepEqual(
    scheduler.listNodes().map((n) => [n.name, n.status]),
    [
      ['host', 'ONLINE'],
      ['box', 'ONLINE'],
    ],
  );
  clock.t += 90_001;
  assert.deepEqual(
    scheduler.listNodes().map((n) => [n.name, n.status]),
    [
      ['host', 'ONLINE'],
      ['box', 'OFFLINE'],
    ],
  );
  assert.deepEqual(scheduler.listNodes()[1].versions, { superswarm: 'x' });
});

test('an idle node that keeps polling stays ONLINE', () => {
  const { scheduler, clock } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const { nodeId } = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  for (let i = 0; i < 3; i += 1) {
    clock.t += 60_000;
    assert.deepEqual(scheduler.lease(nodeId, 2), [], 'nothing to do');
  }
  assert.equal(scheduler.listNodes().find((n) => n.name === 'box').status, 'ONLINE');
});

test('joining again with replace revokes the old node of that name and requeues nothing it lacks', () => {
  const { scheduler } = setup();
  const inv = scheduler.createInvite({ ttlMs: 60_000, uses: 3 });
  const first = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO });
  assert.deepEqual(first.replaced, []);
  assert.throws(
    () => scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO }),
    /--replace/,
  );
  const second = scheduler.enrollNode({ inviteId: inv.id, name: 'box', ...INFO, replace: true });
  assert.deepEqual(second.replaced, [first.nodeId]);
  const byId = Object.fromEntries(scheduler.listNodes().map((n) => [n.id, n.status]));
  assert.equal(byId[first.nodeId], 'REVOKED');
  assert.equal(byId[second.nodeId], 'ONLINE');
});
```

Edit `tests/swarm/store.test.mjs`:

1. Replace:

   ```js
     v1.close();
     const store = openStore(file);
     assert.equal(store.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '2');
     const run = store.get("SELECT * FROM runs WHERE id = 'r1'");
     assert.equal(run.status, 'DONE');
   ```

   with:

   ```js
     v1.close();
     const store = openStore(file);
     assert.equal(store.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '3');
     const run = store.get("SELECT * FROM runs WHERE id = 'r1'");
     assert.equal(run.status, 'DONE');
   ```

2. Replace:

   ```js
     const e1 = store.get("SELECT run_sha, integrated_at FROM epics WHERE id = 'e1'");
     assert.deepEqual({ ...e1 }, { run_sha: 'fed', integrated_at: 7 }, 'backfilled from the event');
     store.close();
     const again = openStore(file);
     assert.equal(again.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '2');
     again.close();
   });
   ```

   with:

   ```js
     const e1 = store.get("SELECT run_sha, integrated_at FROM epics WHERE id = 'e1'");
     assert.deepEqual({ ...e1 }, { run_sha: 'fed', integrated_at: 7 }, 'backfilled from the event');
     const nodeColumns = store.all('PRAGMA table_info(nodes)').map((c) => c.name);
     assert.ok(nodeColumns.includes('joined_at'));
     assert.deepEqual(store.all('SELECT * FROM invites'), []);
     store.close();
     const again = openStore(file);
     assert.equal(again.get("SELECT value FROM meta WHERE key = 'schema_version'").value, '3');
     again.close();
   });
   ```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/swarm/nodes.test.mjs tests/swarm/store.test.mjs`
Expected: FAIL. `scheduler.createInvite` is not a function, and the migrated store is at version 2.

- [ ] **Step 3: Implement**

Edit `swarm/schema.js`:

1. Replace:

   ```js
    */

   export const SCHEMA_VERSION = 2;

   export const SCHEMA_SQL = `
   ```

   with:

   ```js
    */

   export const SCHEMA_VERSION = 3;

   export const SCHEMA_SQL = `
   ```

2. Replace:

   ```js
        WHERE status = 'INTEGRATED' AND run_sha IS NULL`,
     ],
   });
   ```

   with:

   ```js
        WHERE status = 'INTEGRATED' AND run_sha IS NULL`,
     ],
     3: [
       // Remote nodes: when each joined (nodes.credential_hash is in version 1),
       // and the invites join tokens are checked against.
       'ALTER TABLE nodes ADD COLUMN joined_at INTEGER',
       `CREATE TABLE IF NOT EXISTS invites (
         id TEXT PRIMARY KEY,
         expires_at INTEGER NOT NULL,
         max_uses INTEGER NOT NULL,
         used INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL
       )`,
     ],
   });
   ```

Edit `swarm/scheduler.js`:

1. Replace:

   ```js
   import { flatRunPlan, epicChainLengths } from './run-plan.js';
   import { newId } from './ids.js';
   import { runBranch, epicBranch } from './exchange.js';
   import {
   ```

   with:

   ```js
   import { flatRunPlan, epicChainLengths } from './run-plan.js';
   import { newId } from './ids.js';
   import { newCredential, hashCredential } from './remote/tokens.js';
   import { runBranch, epicBranch } from './exchange.js';
   import {
   ```

2. Replace:

   ```js
     const lease = (nodeId, capacity) =>
       store.tx(() => {
         if (capacity <= 0) return [];
         const at = now();
         const rows = store.all(
           `SELECT j.* FROM jobs j JOIN runs r ON r.id = j.run_id
   ```

   with:

   ```js
     const lease = (nodeId, capacity) =>
       store.tx(() => {
         const at = now();
         // A poll is a sign of life even with nothing to lease.
         store.run('UPDATE nodes SET last_seen_at = ? WHERE id = ?', at, nodeId);
         if (capacity <= 0) return [];
         const rows = store.all(
           `SELECT j.* FROM jobs j JOIN runs r ON r.id = j.run_id
   ```

3. Replace:

   ```js
     };

     /** @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result */
     const complete = (nodeId, jobId, epoch, result) =>
       store.tx(() => {
         const at = now();
         const job = holdLease(nodeId, jobId, epoch);
         store.run(
           "UPDATE jobs SET status = 'DONE', output_json = ?, result_ref = ?, updated_at = ? WHERE id = ?",
   ```

   with:

   ```js
     };

     /**
      * Accept a job's result. `publish`, if given, runs inside the transaction
      * once the lease is confirmed and before anything is recorded: the remote
      * server creates the job's result ref there, so the ref exists only for a
      * result accepted under its lease. It must be synchronous; if it throws,
      * nothing is recorded.
      * @param {string} nodeId @param {string} jobId @param {number} epoch @param {any} result
      * @param {(job: any) => void} [publish]
      */
     const complete = (nodeId, jobId, epoch, result, publish) =>
       store.tx(() => {
         const at = now();
         const job = holdLease(nodeId, jobId, epoch);
         publish?.(job);
         store.run(
           "UPDATE jobs SET status = 'DONE', output_json = ?, result_ref = ?, updated_at = ? WHERE id = ?",
   ```

4. Replace:

   ```js
         return id;
       });

     const pauseRun = (/** @type {string} */ runId) =>
   ```

   with:

   ```js
         return id;
       });

     /**
      * Record an invite: a join token with this id may enroll `uses` nodes
      * until `expiresAt`.
      * @param {{ ttlMs: number, uses: number }} o
      */
     const createInvite = ({ ttlMs, uses }) =>
       store.tx(() => {
         const at = now();
         const id = newId('inv');
         store.run(
           'INSERT INTO invites (id, expires_at, max_uses, created_at) VALUES (?, ?, ?, ?)',
           id,
           at + ttlMs,
           uses,
           at,
         );
         return { id, expiresAt: at + ttlMs };
       });

     /**
      * Revoke one node row inside a transaction: its credential stops working
      * and the jobs it holds go back to the queue. Returns how many.
      * @param {any} node @param {number} at
      */
     const revokeRow = (node, at) => {
       store.run("UPDATE nodes SET status = 'REVOKED', credential_hash = NULL WHERE id = ?", node.id);
       const held = store.all(
         "SELECT * FROM jobs WHERE status = 'LEASED' AND lease_node = ?",
         node.id,
       );
       for (const row of held) infraRetry(readJob(row), at, `node ${node.name} was revoked`);
       return held.length;
     };

     /**
      * Enroll a remote node with a verified invite: one use of the invite,
      * a new node row, and a credential returned once and stored hashed.
      * With `replace`, an unrevoked node of the same name is revoked in the
      * same transaction (its jobs go back to the queue), which is how a node
      * joins again after the broker's certificate changed.
      * @param {{ inviteId: string, name: string, maxAgentJobs: number, maxVerify: number, versions: object, replace?: boolean }} o
      */
     const enrollNode = ({ inviteId, name, maxAgentJobs, maxVerify, versions, replace = false }) =>
       store.tx(() => {
         const at = now();
         const invite = store.get('SELECT * FROM invites WHERE id = ?', inviteId);
         if (!invite || invite.expires_at <= at)
           throw Object.assign(new Error('the join token has expired; ask for a new invite'), {
             status: 401,
           });
         if (invite.used >= invite.max_uses)
           throw Object.assign(new Error('the join token has been used up; ask for a new invite'), {
             status: 401,
           });
         if (!/^[\w.-]{1,64}$/.test(name))
           throw Object.assign(new Error(`node name "${name}" may use letters, digits, . _ and -`), {
             status: 400,
           });
         const same = store.all(
           "SELECT * FROM nodes WHERE name = ? AND status != 'REVOKED' AND is_local = 0",
           name,
         );
         if (same.length && !replace)
           throw Object.assign(
             new Error(
               `a node named ${name} has already joined; join again with --replace to take its place, or pick another --name`,
             ),
             { status: 409 },
           );
         for (const old of same) revokeRow(old, at);
         store.run('UPDATE invites SET used = used + 1 WHERE id = ?', inviteId);
         const id = newId('node');
         const credential = newCredential();
         store.run(
           `INSERT INTO nodes (id, name, is_local, trusted_integrator, max_agent_jobs, max_verify,
              versions_json, last_seen_at, status, credential_hash, joined_at)
            VALUES (?, ?, 0, 0, ?, ?, ?, ?, 'ONLINE', ?, ?)`,
           id,
           name,
           maxAgentJobs,
           maxVerify,
           JSON.stringify(versions ?? {}),
           at,
           hashCredential(credential),
           at,
         );
         return { nodeId: id, credential, replaced: same.map((n) => n.id) };
       });

     /**
      * The enrolled, unrevoked node an `Authorization: Bearer <id>.<credential>`
      * header names, or null.
      * @param {string | undefined} header
      */
     const authenticateNode = (header) => {
       const m = String(header ?? '').match(/^Bearer (node_[0-9a-f]+)\.([\w-]+)$/);
       if (!m) return null;
       const row = store.get(
         "SELECT * FROM nodes WHERE id = ? AND status != 'REVOKED' AND credential_hash IS NOT NULL",
         m[1],
       );
       if (!row) return null;
       const want = Buffer.from(row.credential_hash);
       const got = Buffer.from(hashCredential(m[2]));
       return want.length === got.length && crypto.timingSafeEqual(want, got) ? row : null;
     };

     /**
      * Revoke every remote node with this id or name: its credential stops
      * working at once and the jobs it holds go back to the queue.
      * @param {string} idOrName
      */
     const revokeNode = (idOrName) =>
       store.tx(() => {
         const at = now();
         const nodes = store.all(
           "SELECT * FROM nodes WHERE (id = ? OR name = ?) AND is_local = 0 AND status != 'REVOKED'",
           idOrName,
           idOrName,
         );
         let requeued = 0;
         for (const node of nodes) requeued += revokeRow(node, at);
         return { revoked: nodes.map((n) => n.name), requeued };
       });

     /** Every node, with `OFFLINE` for one not heard from in a lease period. */
     const listNodes = () => {
       const at = now();
       return store
         .all(
           `SELECT n.id, n.name, n.is_local, n.status, n.max_agent_jobs, n.versions_json, n.last_seen_at,
              n.joined_at, (SELECT COUNT(*) FROM jobs j WHERE j.status = 'LEASED' AND j.lease_node = n.id) AS leased
            FROM nodes n ORDER BY n.is_local DESC, n.name`,
         )
         .map(({ versions_json, ...n }) => ({
           ...n,
           versions: JSON.parse(versions_json),
           status:
             n.status === 'ONLINE' && !n.is_local && at - n.last_seen_at > leaseMs
               ? 'OFFLINE'
               : n.status,
         }));
     };

     const pauseRun = (/** @type {string} */ runId) =>
   ```

5. Replace:

   ```js
       recoverAfterRestart,
       registerNode,
       pauseRun,
       resumeRun,
   ```

   with:

   ```js
       recoverAfterRestart,
       registerNode,
       createInvite,
       enrollNode,
       authenticateNode,
       revokeNode,
       listNodes,
       pauseRun,
       resumeRun,
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/schema.js swarm/scheduler.js tests/swarm/nodes.test.mjs tests/swarm/store.test.mjs
git commit -m "feat(swarm): enroll, authenticate and revoke remote nodes"
```

---

### Task 4: Git smart-HTTP bridge and ref hook

**Files:**
- Create: `swarm/remote/git-http.js`
- Test: `tests/swarm/git-http.test.mjs`

**Interfaces:**
- Consumes: `git http-backend` (part of git).
- Produces, used by Task 5:
  - `parseGitPath(pathname, searchParams) → { push: false, suffix } | { push: true, jobId, epoch, suffix } | null`, exactly the paths in the Global Constraints.
  - `uploadRef(runId, jobId, epoch) → 'refs/swarm/<run>/in/<job>/<epoch>'`: where a remote node pushes a job's commits.
  - `ensureGitHooks(swarmDir) → hooksDir`: writes `.swarm/hooks/pre-receive` (mode 0755). The hook refuses any ref update whose ref is not `$SWARM_ALLOWED_REF`, every delete, and everything when that variable is unset.
  - `serveGit({ req, res, swarmDir, hooksDir, suffix, push, nodeId, allowedRef }) → Promise<exitCode>`: runs `git http-backend` as CGI with `GIT_PROJECT_ROOT=swarmDir`, `PATH_INFO=/exchange.git<suffix>`, `REMOTE_USER=nodeId`, `SWARM_ALLOWED_REF`, and, through `GIT_CONFIG_COUNT`, `http.uploadpack`/`http.receivepack` set for the one direction the path allows, `core.hooksPath=hooksDir`, `receive.fsckObjects` and `receive.denyDeletes`. It passes `Content-Encoding` and `Git-Protocol` through, and turns the CGI header block into the HTTP response. The hook path is set only for these pushes, so the local node's file:// pushes are unaffected.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/git-http.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseGitPath, ensureGitHooks } from '../../swarm/remote/git-http.js';
import { tmpDir } from './helpers/git-fixture.mjs';

const q = (s) => new URLSearchParams(s);

test('fetches go only to the exchange path, pushes only to a job path', () => {
  assert.deepEqual(parseGitPath('/git/exchange.git/info/refs', q('service=git-upload-pack')), {
    push: false,
    suffix: '/info/refs',
  });
  assert.deepEqual(parseGitPath('/git/exchange.git/git-upload-pack', q('')), {
    push: false,
    suffix: '/git-upload-pack',
  });
  assert.equal(parseGitPath('/git/exchange.git/info/refs', q('service=git-receive-pack')), null);
  assert.equal(parseGitPath('/git/exchange.git/git-receive-pack', q('')), null);
  assert.deepEqual(
    parseGitPath('/git/push/job_0123456789ab/3/exchange.git/git-receive-pack', q('')),
    { push: true, jobId: 'job_0123456789ab', epoch: 3, suffix: '/git-receive-pack' },
  );
  assert.equal(
    parseGitPath(
      '/git/push/job_0123456789ab/3/exchange.git/info/refs',
      q('service=git-upload-pack'),
    ),
    null,
  );
  assert.equal(
    parseGitPath('/git/push/job_0123456789ab/3/exchange.git/git-upload-pack', q('')),
    null,
  );
  for (const p of [
    '/git/../secret',
    '/git/other.git/info/refs',
    '/git/exchange.git/HEAD',
    '/git/exchange.git/objects/info/packs',
  ]) {
    assert.equal(parseGitPath(p, q('service=git-upload-pack')), null, p);
  }
});

const ZERO = '0'.repeat(40);
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

/** Run the hook with ref-update lines on stdin. */
const hook = (dir, lines, allowed) =>
  spawnSync(path.join(dir, 'pre-receive'), {
    input: lines.map((l) => l.join(' ')).join('\n') + '\n',
    env: { PATH: process.env.PATH, ...(allowed ? { SWARM_ALLOWED_REF: allowed } : {}) },
    encoding: 'utf8',
  });

test('the pre-receive hook lets a push update only its own job ref', () => {
  const dir = ensureGitHooks(tmpDir('swarm-hooks'));
  assert.equal(fs.statSync(path.join(dir, 'pre-receive')).mode & 0o111, 0o111);
  const ref = 'refs/swarm/r1/j/job_1/2';
  assert.equal(hook(dir, [[ZERO, A, ref]], ref).status, 0);
  assert.equal(hook(dir, [[A, B, ref]], ref).status, 0);
  const other = hook(
    dir,
    [
      [ZERO, A, ref],
      [ZERO, A, 'refs/heads/swarm/r1'],
    ],
    ref,
  );
  assert.equal(other.status, 1);
  assert.match(other.stdout, /refusing to update refs\/heads\/swarm\/r1/);
  const del = hook(dir, [[A, ZERO, ref]], ref);
  assert.equal(del.status, 1);
  assert.match(del.stdout, /refusing to delete/);
  assert.equal(hook(dir, [[ZERO, A, ref]], null).status, 1, 'no allowed ref: nothing goes');
  assert.equal(ensureGitHooks(path.dirname(dir)), dir, 'writing it again is harmless');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/git-http.test.mjs`
Expected: FAIL. `swarm/remote/git-http.js` does not exist.

- [ ] **Step 3: Implement**

Create `swarm/remote/git-http.js`:

```js
// @ts-check
/**
 * Git smart-HTTP for remote nodes, over the broker's own HTTPS server:
 * `git http-backend` run as a CGI program against the exchange repo only.
 *
 *   /git/exchange.git/…                         fetch (upload-pack) only
 *   /git/push/<job>/<epoch>/exchange.git/…      push (receive-pack) only
 *
 * The caller has authenticated the node and, for a push, checked that the
 * node holds that job's lease at that epoch. The backend then runs with
 * `SWARM_ALLOWED_REF` set to the job's upload ref, and a pre-receive hook
 * refuses every other ref update, deletes included.
 *
 * A node never writes a job's result ref. Its push lands in the job's
 * upload ref (`uploadRef`), scratch space nothing else reads; the broker
 * creates the result ref itself when it accepts the result, in the same
 * transaction that checks the lease. A push that arrives after its lease
 * was lost can only change its own upload ref.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PRE_RECEIVE = `#!/bin/sh
# superswarm: a remote node may update only the upload ref of a job it holds.
status=0
while read -r old new ref; do
  case "$new" in
    *[!0]*) ;;
    *) echo "superswarm: refusing to delete $ref"; status=1; continue ;;
  esac
  if [ -z "$SWARM_ALLOWED_REF" ] || [ "$ref" != "$SWARM_ALLOWED_REF" ]; then
    echo "superswarm: refusing to update $ref (this push may update only $SWARM_ALLOWED_REF)"
    status=1
  fi
done
exit $status
`;

/**
 * Where a remote node pushes a job's commits: scratch, read only by the
 * broker when that job's result is accepted.
 * @param {string} runId @param {string} jobId @param {number} epoch
 */
export const uploadRef = (runId, jobId, epoch) => `refs/swarm/${runId}/in/${jobId}/${epoch}`;

/** Write the hook the backend uses. @param {string} swarmDir */
export const ensureGitHooks = (swarmDir) => {
  const dir = path.join(swarmDir, 'hooks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pre-receive');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== PRE_RECEIVE)
    fs.writeFileSync(file, PRE_RECEIVE);
  fs.chmodSync(file, 0o755);
  return dir;
};

const FETCH = /^\/git\/exchange\.git(\/info\/refs|\/git-upload-pack)$/;
const PUSH =
  /^\/git\/push\/(job_[0-9a-f]+)\/(\d+)\/exchange\.git(\/info\/refs|\/git-receive-pack)$/;

/**
 * What a /git/ path asks for, or null when it is not one this server offers.
 * @param {string} pathname @param {URLSearchParams} query
 * @returns {{ push: false, suffix: string } | { push: true, jobId: string, epoch: number, suffix: string } | null}
 */
export const parseGitPath = (pathname, query) => {
  const service = query.get('service');
  let m = pathname.match(FETCH);
  if (m) {
    if (m[1] === '/info/refs' && service !== 'git-upload-pack') return null;
    return { push: false, suffix: m[1] };
  }
  m = pathname.match(PUSH);
  if (m) {
    if (m[3] === '/info/refs' && service !== 'git-receive-pack') return null;
    return { push: true, jobId: m[1], epoch: Number(m[2]), suffix: m[3] };
  }
  return null;
};

/**
 * Hand one request to `git http-backend`.
 * @param {{ req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, swarmDir: string, hooksDir: string, suffix: string, push: boolean, nodeId: string, allowedRef?: string | null }} o
 */
export const serveGit = ({
  req,
  res,
  swarmDir,
  hooksDir,
  suffix,
  push,
  nodeId,
  allowedRef = null,
}) =>
  new Promise((resolve) => {
    const url = new URL(req.url ?? '/', 'https://localhost');
    /** @type {[string, string][]} */
    const config = [
      ['http.uploadpack', push ? 'false' : 'true'],
      ['http.receivepack', push ? 'true' : 'false'],
      ['core.hooksPath', hooksDir],
      ['receive.fsckObjects', 'true'],
      ['receive.denyDeletes', 'true'],
    ];
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_PROJECT_ROOT: swarmDir,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `/exchange.git${suffix}`,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method ?? 'GET',
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      REMOTE_USER: nodeId,
      REMOTE_ADDR: req.socket.remoteAddress ?? '',
      GIT_CONFIG_COUNT: String(config.length),
      ...Object.fromEntries(
        config.flatMap(([k, v], i) => [
          [`GIT_CONFIG_KEY_${i}`, k],
          [`GIT_CONFIG_VALUE_${i}`, v],
        ]),
      ),
    };
    if (req.headers['content-length']) env.CONTENT_LENGTH = String(req.headers['content-length']);
    if (req.headers['content-encoding'])
      env.HTTP_CONTENT_ENCODING = String(req.headers['content-encoding']);
    if (req.headers['git-protocol']) env.GIT_PROTOCOL = String(req.headers['git-protocol']);
    if (allowedRef) env.SWARM_ALLOWED_REF = allowedRef;

    const child = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    req.pipe(child.stdin);
    child.stdin.on('error', () => {});
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    /** @type {Buffer} */
    let head = Buffer.alloc(0);
    let headersSent = false;
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      if (headersSent) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      let end = head.indexOf('\r\n\r\n');
      let sep = 4;
      if (end < 0) {
        end = head.indexOf('\n\n');
        sep = 2;
      }
      if (end < 0) return;
      let status = 200;
      /** @type {Record<string, string>} */
      const headers = {};
      for (const line of head.subarray(0, end).toString('utf8').split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const name = line.slice(0, i).trim();
        const value = line.slice(i + 1).trim();
        if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0]) || 200;
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      headersSent = true;
      const rest = head.subarray(end + sep);
      if (rest.length) res.write(rest);
    });
    child.on('close', (code) => {
      if (!headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(`git http-backend failed (${code}): ${stderr.slice(-500)}`);
      } else res.end();
      resolve(code);
    });
  });
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/swarm/git-http.test.mjs`
Expected: PASS. (`serveGit` itself is exercised over real HTTPS in Task 5.)

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/remote/git-http.js tests/swarm/git-http.test.mjs
git commit -m "feat(swarm): serve the exchange repo over git smart-HTTP with a ref hook"
```

---

### Task 5: Node server and pinned client

**Files:**
- Create: `swarm/remote/server.js`
- Create: `swarm/remote/client.js`
- Create: `tests/swarm/helpers/remote-broker.mjs`
- Test: `tests/swarm/remote-server.test.mjs`

**Interfaces:**
- Consumes: Task 1 (`verifyToken`, protocol constants), Task 2 (a certificate), Task 3 (`enrollNode`, `authenticateNode`), Task 4 (`parseGitPath`, `serveGit`, `ensureGitHooks`); phase 1's `scheduler.lease/heartbeat/complete/failJob/registerNode`, `StaleLeaseError` (status 409) and `jobRef`.
- Produces, used by Tasks 7, 8 and 9:
  - `startRemoteServer({ scheduler, store, exchange, swarmDir, cert, key, secret, host, port, version, jobSettings, onChange, log, now }) → Promise<{ server, port, close }>`. Routes:
    - `GET /node/v1/hello` → `{ protocol, version }`, no credential.
    - `POST /node/v1/join` `{ token, name, maxAgentJobs, maxVerify, versions, replace }` → `{ nodeId, credential, replaced, protocol, version }`.
    - `POST /node/v1/register` → `{ nodeId, name, settings: jobSettings() }`; `lease` `{ capacity }` → `{ jobs }` (capped at the node's registered `maxAgentJobs`); `heartbeat` `{ leases }`; `complete` `{ jobId, epoch, result }`; `fail` `{ jobId, epoch, error, usage }`. All need the node credential (else 401) and the protocol header (else 426, before the body is read).
    - `complete` checks a non-null `result.ref` is the job's own result ref and that the job's upload ref holds `result.headSha` (else 400); a stale lease is 409. The broker then creates the result ref itself, with `git update-ref <ref> <headSha> ''` (create, never move), as the `publish` step of `scheduler.complete`: inside the transaction, after the lease is confirmed and before the result is recorded. If the ref cannot be created (it exists), the answer is 409 and nothing is recorded. So a result ref exists only for a result accepted under its lease. Afterwards the job's upload refs, every epoch, are deleted. Reported usage goes through `cleanUsage` on both `complete` and `fail`.
    - `/git/…`: node credential (else 401 with `WWW-Authenticate`), then `parseGitPath` (else 404); a push needs the lease at that epoch (else 409, logged as `refused a push from node <name> for job <id> epoch <n>: …`) and runs with that job's upload ref as `SWARM_ALLOWED_REF`. A push that arrives after its lease was lost (it passed the check at its start) can change only its own upload ref, which nothing reads.
  - `cleanUsage(usage) → { costUsd, inputTokens, outputTokens, model } | undefined`: non-numbers and negatives become 0, tokens are rounded.
  - `fetchPeerCert(url) → { cert, fingerprint }`: the certificate a broker presents, unverified, for a joining node to compare with its token.
  - `createRemoteClient({ url, cert, fingerprint, nodeId?, credential?, timeoutMs? })` with `hello`, `join`, `register` (keeps the sent `settings`, read with `settings()`), `lease`, `heartbeat`, `complete`, `fail` — the local client's shape. It trusts only `cert` and checks the fingerprint in `checkServerIdentity`. An IPv6 URL (`https://[::1]:…`) connects to the bare address, and an IP address gets no SNI name. Broker errors are `BrokerError` with `status`, and `retryable` for a 5xx. Network errors, and a reply cut off after its headers, read `cannot reach <url>: …` or `closed the connection mid-answer` and are `retryable`, so a caller never waits on a request that cannot settle.
  - `endpoint(url) → { host, port, servername }`, exported for its test.
  - `tests/swarm/helpers/remote-broker.mjs`: `remoteBroker(t)` (a real exchange repo, a run `r1` of two tasks writing `a.js` and `b.js`, the server on 127.0.0.1, `invite()`, `enroll(name)`, `closeRemote()`), `task`, `JOB_SETTINGS`.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/helpers/remote-broker.mjs`:

```js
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

export const remoteBroker = async (t) => {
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
```

Create `tests/swarm/remote-server.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import path from 'node:path';
import { git, gitOut } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { uploadRef } from '../../swarm/remote/git-http.js';
import { ensureCert } from '../../swarm/remote/tls.js';
import { cleanUsage } from '../../swarm/remote/server.js';
import {
  createRemoteClient,
  fetchPeerCert,
  BrokerError,
  endpoint,
} from '../../swarm/remote/client.js';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir, writeFile, commitAll } from './helpers/git-fixture.mjs';

test('remote spend is reduced to numbers the budget can add', () => {
  assert.equal(cleanUsage(undefined), undefined);
  assert.deepEqual(cleanUsage({ costUsd: 'lots', inputTokens: -4, outputTokens: 2.6, model: 7 }), {
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 3,
    model: 'unknown',
  });
  assert.deepEqual(cleanUsage({ costUsd: 0.25, inputTokens: 10, outputTokens: 5, model: 'm' }), {
    costUsd: 0.25,
    inputTokens: 10,
    outputTokens: 5,
    model: 'm',
  });
});

test('hello needs nothing; the certificate is pinned by fingerprint', async (t) => {
  const b = await remoteBroker(t);
  const peer = await fetchPeerCert(b.url);
  assert.equal(peer.fingerprint, b.fingerprint);
  const anon = createRemoteClient({ url: b.url, cert: peer.cert, fingerprint: b.fingerprint });
  assert.deepEqual(await anon.hello(), { protocol: 1, version: '9.9.9' });
  const other = ensureCert(tmpDir('swarm-tls-other'), ['127.0.0.1']);
  const wrongPin = createRemoteClient({
    url: b.url,
    cert: peer.cert,
    fingerprint: other.fingerprint,
  });
  await assert.rejects(wrongPin.hello(), /not the one this node joined/);
  const wrongCa = createRemoteClient({ url: b.url, cert: other.cert, fingerprint: b.fingerprint });
  await assert.rejects(wrongCa.hello(), /cannot reach/);
  await assert.rejects(fetchPeerCert('http://127.0.0.1:1'), /must be https/);
  await assert.rejects(anon.register({}), (e) => e instanceof BrokerError && e.status === 401);
});

test('register, lease, heartbeat; a stale or foreign result is refused', async (t) => {
  const b = await remoteBroker(t);
  const { client, nodeId } = b.enroll('n1');
  assert.equal(
    await client.register({ maxAgentJobs: 1, maxVerify: 1, versions: { superswarm: 'x' } }),
    nodeId,
  );
  assert.equal(client.settings().heartbeatMs, 1000);
  assert.ok(b.logs.includes('node n1 connected (x)'));
  const jobs = await client.lease(nodeId, 5);
  assert.equal(jobs.length, 1, 'capped at the registered maxAgentJobs');
  const [job] = jobs;
  assert.deepEqual(await client.heartbeat(nodeId, [{ id: job.id, epoch: job.epoch }]), {
    renewed: [job.id],
    lost: [],
  });
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch, { ref: 'refs/heads/main', headSha: b.baseSha }),
    (e) => e.status === 400 && /result ref must be/.test(e.message),
  );
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch, {
      ref: jobRef('r1', job.id, job.epoch),
      headSha: b.baseSha,
    }),
    /was not pushed/,
  );
  await assert.rejects(
    client.complete(nodeId, job.id, job.epoch + 1, { ref: null }),
    (e) => e.status === 409,
  );
  await client.fail(nodeId, job.id, job.epoch, 'runner crashed', {
    costUsd: 0.5,
    inputTokens: 3,
    outputTokens: 4,
    model: 'm',
  });
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'READY');
  assert.equal(b.store.get("SELECT spent_tokens FROM runs WHERE id = 'r1'").spent_tokens, 7);
});

test('a node speaking another protocol is told how to upgrade', async (t) => {
  const b = await remoteBroker(t);
  const { nodeId, credential } = b.enroll('n1');
  const res = await new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: new URL(b.url).port,
        path: '/node/v1/lease',
        method: 'POST',
        ca: b.cert,
        headers: {
          'x-superswarm-protocol': '999',
          authorization: `Bearer ${nodeId}.${credential}`,
        },
      },
      (r) => {
        let text = '';
        r.on('data', (c) => (text += c));
        r.on('end', () => resolve({ status: r.statusCode, body: JSON.parse(text) }));
      },
    );
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(res.status, 426);
  assert.match(res.body.error, /npx github:taylorelley\/superswarm#v9\.9\.9 node/);
});

test('git over HTTPS: partial clone, only the held job upload ref, stale epochs refused, revoked nodes shut out', async (t) => {
  const b = await remoteBroker(t);
  const n = b.enroll('n1');
  await n.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const [job] = await n.client.lease(n.nodeId, 1);
  const work = tmpDir('swarm-node-work');
  const clone = path.join(work, 'c');
  await git(work, ['clone', '-q', '--filter=blob:none', `${b.url}/git/exchange.git`, clone], {
    env: n.gitEnv,
  });
  assert.equal(await gitOut(clone, ['rev-parse', 'HEAD']), b.baseSha);
  writeFile(clone, 'a.js', 'one\n');
  const head = await commitAll(clone, 'task 1');
  const pushUrl = (id, epoch) => `${b.url}/git/push/${id}/${epoch}/exchange.git`;
  const ref = jobRef('r1', job.id, job.epoch);
  const upload = uploadRef('r1', job.id, job.epoch);
  const push = (env, url, spec) => git(clone, ['push', url, spec], { env, allowFail: true });

  assert.notEqual(
    (await push(n.gitEnv, `${b.url}/git/exchange.git`, `HEAD:${upload}`)).code,
    0,
    'the fetch URL takes no pushes',
  );
  const other = await push(n.gitEnv, pushUrl(job.id, job.epoch), 'HEAD:refs/heads/swarm/r1');
  assert.notEqual(other.code, 0);
  assert.match(other.stderr, /refusing to update refs\/heads\/swarm\/r1/);
  assert.equal(await gitOut(b.exchange, ['rev-parse', 'refs/heads/swarm/r1']), b.baseSha);

  // The node never writes the result ref itself.
  const direct = await push(n.gitEnv, pushUrl(job.id, job.epoch), `HEAD:${ref}`);
  assert.notEqual(direct.code, 0);
  assert.match(direct.stderr, /may update only refs\/swarm\/r1\/in\//);
  assert.equal((await push(n.gitEnv, pushUrl(job.id, job.epoch), `HEAD:${upload}`)).code, 0);
  assert.equal(await gitOut(b.exchange, ['rev-parse', upload]), head);
  assert.notEqual(
    (await push(n.gitEnv, pushUrl(job.id, job.epoch), `:${upload}`)).code,
    0,
    'no deletes',
  );
  assert.equal(await gitOut(b.exchange, ['rev-parse', upload]), head);
  const missing = await git(b.exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true });
  assert.notEqual(missing.code, 0, 'no result ref before the result is accepted');
  await n.client.complete(n.nodeId, job.id, job.epoch, {
    ref,
    headSha: head,
    outcome: 'done',
    usage: { costUsd: 'x' },
  });
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  assert.equal(b.results.at(-1).usage.costUsd, 0);
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), head, 'made on acceptance');
  const gone = await git(b.exchange, ['rev-parse', '-q', '--verify', upload], { allowFail: true });
  assert.notEqual(gone.code, 0, 'the upload ref is dropped');

  // The lease is lost (here: expired and reaped): a push for that epoch is refused before git runs.
  const [second] = await n.client.lease(n.nodeId, 1);
  b.clock.t += 200_000;
  b.scheduler.reap();
  const secondRef = uploadRef('r1', second.id, second.epoch);
  assert.notEqual(
    (await push(n.gitEnv, pushUrl(second.id, second.epoch), `HEAD:${secondRef}`)).code,
    0,
  );
  assert.ok(b.logs.some((l) => l.includes(`refused a push from node n1 for job ${second.id}`)));
  assert.equal(
    (await git(b.exchange, ['rev-parse', '-q', '--verify', secondRef], { allowFail: true })).code,
    1,
  );

  // Another node cannot push under this node's lease.
  const m = b.enroll('n2');
  const [third] = await n.client.lease(n.nodeId, 1);
  const thirdRef = uploadRef('r1', third.id, third.epoch);
  assert.notEqual(
    (await push(m.gitEnv, pushUrl(third.id, third.epoch), `HEAD:${thirdRef}`)).code,
    0,
  );

  // Revoked: no fetch, no protocol. Without a credential: nothing either.
  b.scheduler.revokeNode('n1');
  assert.notEqual(
    (await git(clone, ['fetch', 'origin'], { env: n.gitEnv, allowFail: true })).code,
    0,
  );
  const ls = (env) =>
    git(work, ['ls-remote', `${b.url}/git/exchange.git`], { env, allowFail: true });
  assert.notEqual((await ls(n.gitEnv)).code, 0);
  await assert.rejects(n.client.lease(n.nodeId, 1), (e) => e.status === 401);
  assert.notEqual((await ls({ GIT_SSL_CAINFO: b.certFile })).code, 0);
  assert.match((await ls(m.gitEnv)).stdout, /refs\/heads\/swarm\/r1/);
});

test('an IPv6 URL connects to the bare address, with no SNI for an IP', () => {
  assert.deepEqual(endpoint(new URL('https://[::1]:7443')), {
    host: '::1',
    port: 7443,
    servername: undefined,
  });
  assert.deepEqual(endpoint(new URL('https://10.0.0.2:7443')), {
    host: '10.0.0.2',
    port: 7443,
    servername: undefined,
  });
  assert.deepEqual(endpoint(new URL('https://broker.lan')), {
    host: 'broker.lan',
    port: 443,
    servername: 'broker.lan',
  });
});

test('a reply cut off mid-body is a retryable error, not a hang', async (t) => {
  const { cert, key, fingerprint } = ensureCert(tmpDir('swarm-tls-cut'), ['127.0.0.1']);
  const server = https.createServer({ cert, key }, (req, res) => {
    // Promise a long body, send part of it, then drop the connection.
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"partial":');
    setTimeout(() => res.socket.destroy(), 20);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `https://127.0.0.1:${server.address().port}`;
  const client = createRemoteClient({ url, cert, fingerprint });
  await assert.rejects(
    client.register({}),
    (e) => e.retryable === true && /mid-answer/.test(e.message),
  );
});

test('a result ref is made only for a result accepted under its lease, and never moved', async (t) => {
  const b = await remoteBroker(t);
  const n = b.enroll('n1');
  await n.client.register({ maxAgentJobs: 2, maxVerify: 1, versions: {} });
  const [job] = await n.client.lease(n.nodeId, 1);
  const work = tmpDir('swarm-node-work');
  const clone = path.join(work, 'c');
  await git(work, ['clone', '-q', '--filter=blob:none', `${b.url}/git/exchange.git`, clone], {
    env: n.gitEnv,
  });
  writeFile(clone, 'a.js', 'one\n');
  const head = await commitAll(clone, 'task 1');
  const pushTo = (j) =>
    git(
      clone,
      [
        'push',
        `${b.url}/git/push/${j.id}/${j.epoch}/exchange.git`,
        `HEAD:${uploadRef('r1', j.id, j.epoch)}`,
      ],
      { env: n.gitEnv },
    );
  const has = async (ref) =>
    (await git(b.exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true })).code === 0;
  const done = (j) =>
    n.client.complete(n.nodeId, j.id, j.epoch, {
      ref: jobRef('r1', j.id, j.epoch),
      headSha: head,
      outcome: 'done',
    });

  // The push lands, then the lease is lost before the result arrives: the
  // upload is left as scratch, and no result ref is made.
  await pushTo(job);
  b.clock.t += 200_000;
  b.scheduler.reap();
  await assert.rejects(done(job), (e) => e.status === 409);
  assert.equal(await has(jobRef('r1', job.id, job.epoch)), false);

  // Leased again: a result ref that already exists is never moved, and the
  // result is not recorded.
  const [again] = await n.client.lease(n.nodeId, 1);
  assert.equal(again.id, job.id);
  await pushTo(again);
  const ref = jobRef('r1', again.id, again.epoch);
  await git(b.exchange, ['update-ref', ref, b.baseSha]);
  await assert.rejects(done(again), (e) => e.status === 409 && /could not create/.test(e.message));
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), b.baseSha);
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'LEASED');

  // Once the way is clear, the result is accepted and the ref made with it;
  // every upload ref of the job is dropped.
  await git(b.exchange, ['update-ref', '-d', ref]);
  await done(again);
  assert.equal(await gitOut(b.exchange, ['rev-parse', ref]), head);
  assert.equal(b.store.get('SELECT status FROM jobs WHERE id = ?', job.id).status, 'DONE');
  assert.equal(await has(uploadRef('r1', job.id, job.epoch)), false);
  assert.equal(await has(uploadRef('r1', again.id, again.epoch)), false);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/remote-server.test.mjs`
Expected: FAIL. `swarm/remote/server.js` does not exist.

- [ ] **Step 3: Implement**

Create `swarm/remote/server.js`:

```js
// @ts-check
/**
 * The broker's HTTPS server for remote nodes: the node protocol under
 * /node/v1/ and git smart-HTTP under /git/. It listens only after an
 * invite (`superswarm invite`), on the host and port the invite chose.
 * Every route but `hello` and `join` needs a node credential; every route
 * but `hello` needs the node to speak this broker's protocol version.
 */
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { git } from '../git.js';
import { jobRef } from '../exchange.js';
import { verifyToken } from './tokens.js';
import { PROTOCOL, PROTOCOL_HEADER, upgradeCommand } from './protocol.js';
import { parseGitPath, serveGit, ensureGitHooks, uploadRef } from './git-http.js';

const MAX_BODY = 16 * 1024 * 1024;

/**
 * Spend a remote node reports, reduced to numbers the budget can add up.
 * @param {any} usage
 */
export const cleanUsage = (usage) => {
  if (!usage || typeof usage !== 'object') return undefined;
  const n = (/** @type {unknown} */ v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  return {
    costUsd: n(usage.costUsd),
    inputTokens: Math.round(n(usage.inputTokens)),
    outputTokens: Math.round(n(usage.outputTokens)),
    model: typeof usage.model === 'string' ? usage.model.slice(0, 200) : 'unknown',
  };
};

/** @param {number} status @param {string} message */
const httpError = (status, message) => Object.assign(new Error(message), { status });

/**
 * @param {{
 *   scheduler: ReturnType<typeof import('../scheduler.js').createScheduler>,
 *   store: import('../store.js').Store,
 *   exchange: string,
 *   swarmDir: string,
 *   cert: string,
 *   key: string,
 *   secret: string,
 *   host: string,
 *   port: number,
 *   version: string,
 *   jobSettings: () => object,
 *   onChange?: () => void,
 *   log?: (msg: string) => void,
 *   now?: () => number,
 * }} o
 * @returns {Promise<{ server: https.Server, port: number, close: () => Promise<void> }>}
 */
export const startRemoteServer = ({
  scheduler,
  store,
  exchange,
  swarmDir,
  cert,
  key,
  secret,
  host,
  port,
  version,
  jobSettings,
  onChange = () => {},
  log = () => {},
  now = Date.now,
}) => {
  const hooksDir = ensureGitHooks(swarmDir);

  /** @param {import('node:http').IncomingMessage} req */
  const readJson = async (req) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw httpError(413, 'request body too large');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw httpError(400, 'the request body is not JSON');
    }
  };

  /** @param {any} node @param {string} jobId @param {number} epoch */
  const leaseHeld = (node, jobId, epoch) =>
    store.get(
      "SELECT * FROM jobs WHERE id = ? AND status = 'LEASED' AND lease_node = ? AND lease_epoch = ?",
      jobId,
      node.id,
      epoch,
    );

  /**
   * A remote result may name only its own job's ref, and the node must have
   * pushed the commit it reports to that job's upload ref. Returns the step
   * that creates the result ref, for `scheduler.complete` to run inside the
   * transaction that checks the lease: the ref then exists only for a result
   * accepted under its lease, and is never moved once made.
   * @param {any} node @param {string} jobId @param {number} epoch @param {any} result
   * @returns {Promise<((job: any) => void) | undefined>}
   */
  const resultPublisher = async (node, jobId, epoch, result) => {
    if (!result || typeof result !== 'object') throw httpError(400, 'result must be an object');
    if (result.ref === null || result.ref === undefined) return undefined;
    const job = leaseHeld(node, jobId, epoch);
    if (!job) return undefined; // complete() answers 409 for a stale lease
    const want = jobRef(job.run_id, jobId, epoch);
    if (result.ref !== want) throw httpError(400, `result ref must be ${want}`);
    const upload = uploadRef(job.run_id, jobId, epoch);
    const r = await git(exchange, ['rev-parse', '--verify', '-q', `${upload}^{commit}`], {
      allowFail: true,
    });
    if (r.code !== 0 || r.stdout.trim() !== result.headSha)
      throw httpError(400, `the commit for ${want} was not pushed`);
    return () => {
      // Synchronous, inside the scheduler's transaction. An empty old value
      // makes git create the ref or fail: it is never moved.
      try {
        execFileSync('git', ['update-ref', want, result.headSha, ''], {
          cwd: exchange,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch (error) {
        throw httpError(
          409,
          `could not create ${want}: ${String(/** @type {any} */ (error).stderr ?? error).trim()}`,
        );
      }
    };
  };

  /** Drop a job's upload refs once its result is in: they are scratch. @param {string} runId @param {string} jobId */
  const dropUploads = async (runId, jobId) => {
    const refs = await git(
      exchange,
      ['for-each-ref', '--format=%(refname)', `refs/swarm/${runId}/in/${jobId}/`],
      { allowFail: true },
    );
    for (const ref of refs.stdout.split('\n').filter(Boolean))
      await git(exchange, ['update-ref', '-d', ref], { allowFail: true });
  };

  /** @type {Record<string, (node: any, body: any) => Promise<unknown> | unknown>} */
  const nodeRoutes = {
    register: (node, body) => {
      scheduler.registerNode({
        id: node.id,
        name: node.name,
        isLocal: false,
        maxAgentJobs: Math.max(0, Math.floor(Number(body.maxAgentJobs) || 0)),
        maxVerify: Math.max(1, Math.floor(Number(body.maxVerify) || 1)),
        versions: body.versions ?? {},
      });
      log(`node ${node.name} connected (${body.versions?.superswarm ?? '?'})`);
      return { nodeId: node.id, name: node.name, settings: jobSettings() };
    },
    lease: (node, body) => {
      const current = store.get('SELECT max_agent_jobs FROM nodes WHERE id = ?', node.id);
      const capacity = Math.min(Number(body.capacity) || 0, current?.max_agent_jobs ?? 0);
      return { jobs: scheduler.lease(node.id, capacity) };
    },
    heartbeat: (node, body) =>
      scheduler.heartbeat(node.id, Array.isArray(body.leases) ? body.leases : []),
    complete: async (node, body) => {
      const jobId = String(body.jobId);
      const publish = await resultPublisher(node, jobId, Number(body.epoch), body.result);
      const result = { ...body.result, usage: cleanUsage(body.result.usage) };
      scheduler.complete(node.id, jobId, Number(body.epoch), result, publish);
      onChange();
      const runId = store.get('SELECT run_id FROM jobs WHERE id = ?', jobId)?.run_id;
      if (runId) await dropUploads(runId, jobId);
      return { ok: true };
    },
    fail: (node, body) => {
      scheduler.failJob(
        node.id,
        String(body.jobId),
        Number(body.epoch),
        String(body.error ?? 'unknown error'),
        cleanUsage(body.usage),
      );
      onChange();
      return { ok: true };
    },
  };

  const server = https.createServer({ cert, key }, async (req, res) => {
    /** @param {number} code @param {unknown} data */
    const send = (code, data) => {
      if (res.headersSent) return res.end();
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const url = new URL(req.url ?? '/', 'https://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/node/v1/hello')
        return send(200, { protocol: PROTOCOL, version });

      if (url.pathname.startsWith('/git/')) {
        const node = scheduler.authenticateNode(req.headers.authorization);
        if (!node) {
          res.writeHead(401, { 'www-authenticate': 'Bearer realm="superswarm"' });
          return res.end('superswarm: this node is not enrolled, or it was revoked\n');
        }
        const what = parseGitPath(url.pathname, url.searchParams);
        if (!what) return send(404, { error: 'no such repository path' });
        /** @type {string | null} */
        let allowedRef = null;
        if (what.push) {
          const job = leaseHeld(node, what.jobId, what.epoch);
          if (!job) {
            log(
              `refused a push from node ${node.name} for job ${what.jobId} epoch ${what.epoch}: it no longer holds that lease`,
            );
            res.writeHead(409, { 'content-type': 'text/plain' });
            return res.end(`superswarm: the lease on ${what.jobId} epoch ${what.epoch} is gone\n`);
          }
          allowedRef = uploadRef(job.run_id, what.jobId, what.epoch);
        }
        await serveGit({
          req,
          res,
          swarmDir,
          hooksDir,
          suffix: what.suffix,
          push: what.push,
          nodeId: node.id,
          allowedRef,
        });
        return undefined;
      }

      const m = url.pathname.match(/^\/node\/v1\/(\w+)$/);
      if (!m || req.method !== 'POST')
        return send(404, { error: `no route ${req.method} ${url.pathname}` });
      if (String(req.headers[PROTOCOL_HEADER] ?? '') !== String(PROTOCOL)) {
        return send(426, {
          error: `this broker runs superswarm ${version} (protocol ${PROTOCOL}); upgrade this node: ${upgradeCommand(version)}`,
          protocol: PROTOCOL,
          version,
        });
      }
      const body = await readJson(req);
      if (m[1] === 'join') {
        const payload = verifyToken(secret, String(body.token ?? ''), now());
        const enrolled = scheduler.enrollNode({
          inviteId: payload.id,
          name: String(body.name ?? ''),
          maxAgentJobs: Math.max(0, Math.floor(Number(body.maxAgentJobs) || 0)),
          maxVerify: Math.max(1, Math.floor(Number(body.maxVerify) || 1)),
          versions: body.versions ?? {},
          replace: body.replace === true,
        });
        log(
          `node ${body.name} joined as ${enrolled.nodeId}` +
            (enrolled.replaced.length ? ` (replacing ${enrolled.replaced.join(', ')})` : ''),
        );
        return send(200, { ...enrolled, protocol: PROTOCOL, version });
      }
      const route = nodeRoutes[m[1]];
      if (!route) return send(404, { error: `no route ${req.method} ${url.pathname}` });
      const node = scheduler.authenticateNode(req.headers.authorization);
      if (!node) return send(401, { error: 'this node is not enrolled, or it was revoked' });
      return send(200, await route(node, body));
    } catch (error) {
      const e = /** @type {any} */ (error);
      return send(e.status ?? 500, { error: e.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({
        server,
        port: address.port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
};
```

Create `swarm/remote/client.js`:

```js
// @ts-check
/**
 * A remote node's connection to its broker: the node protocol over HTTPS,
 * with the broker's certificate pinned by fingerprint. Same shape as the
 * local client (swarm/client-local.js), so the node daemon cannot tell
 * them apart.
 */
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import net from 'node:net';
import { PROTOCOL, PROTOCOL_HEADER } from './protocol.js';

/** @param {Buffer} der */
const pemOf = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    ?.join('\n')}\n-----END CERTIFICATE-----\n`;

/**
 * The certificate a broker presents, unverified: a joining node compares
 * its fingerprint with the one in the join token before trusting it.
 * @param {string} url @param {number} [timeoutMs]
 * @returns {Promise<{ cert: string, fingerprint: string }>}
 */
export const fetchPeerCert = (url, timeoutMs = 10000) =>
  new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') {
      reject(new Error(`the broker URL must be https:// (got ${url})`));
      return;
    }
    const socket = tls.connect({ ...endpoint(u), rejectUnauthorized: false });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`no answer from ${url} within ${timeoutMs / 1000}s`));
    });
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate();
      socket.end();
      if (!peer?.raw) reject(new Error(`${url} presented no certificate`));
      else
        resolve({
          cert: pemOf(peer.raw),
          fingerprint: new crypto.X509Certificate(peer.raw).fingerprint256,
        });
    });
    socket.once('error', (error) => reject(new Error(`cannot reach ${url}: ${error.message}`)));
  });

/**
 * Where to connect for a broker URL: its host without IPv6 brackets
 * (`URL.hostname` keeps them), and the TLS server name (none for an IP).
 * @param {URL} u
 */
export const endpoint = (u) => {
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  return { host, port: Number(u.port || 443), servername: net.isIP(host) ? undefined : host };
};

/** An error from the broker, with its HTTP status. A 5xx is worth retrying. */
export class BrokerError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = 'BrokerError';
    this.status = status;
    this.retryable = status >= 500;
  }
}

/** The broker could not be reached: worth retrying. @param {string} message */
const unreachable = (message) => Object.assign(new Error(message), { retryable: true });

/**
 * @param {{ url: string, cert: string, fingerprint: string, nodeId?: string, credential?: string, timeoutMs?: number }} o
 */
export const createRemoteClient = ({
  url,
  cert,
  fingerprint,
  nodeId,
  credential,
  timeoutMs = 30000,
}) => {
  const base = new URL(url);
  /** @type {any} */
  let settings = null;

  /**
   * @param {string} method @param {string} route @param {unknown} [body]
   * @returns {Promise<any>}
   */
  const request = (method, route, body) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const req = https.request(
        {
          ...endpoint(base),
          path: route,
          method,
          ca: cert,
          checkServerIdentity: (_host, peer) =>
            peer.fingerprint256 === fingerprint
              ? undefined
              : new Error(
                  `the broker's certificate (${peer.fingerprint256}) is not the one this node joined (${fingerprint})`,
                ),
          headers: {
            [PROTOCOL_HEADER]: String(PROTOCOL),
            ...(credential ? { authorization: `Bearer ${nodeId}.${credential}` } : {}),
            ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
          },
          timeout: timeoutMs,
        },
        (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          // A connection cut after the headers ends neither the body nor the request.
          res.on('close', () => {
            if (!res.complete)
              reject(unreachable(`the broker at ${url} closed the connection mid-answer`));
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            /** @type {any} */
            let parsed;
            try {
              parsed = text ? JSON.parse(text) : {};
            } catch {
              parsed = { error: text.trim() };
            }
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) resolve(parsed);
            else
              reject(
                new BrokerError(
                  status,
                  /** @type {any} */ (parsed).error ?? `the broker answered ${status}`,
                ),
              );
          });
        },
      );
      req.on('timeout', () =>
        req.destroy(new Error(`no answer from ${url} within ${timeoutMs / 1000}s`)),
      );
      req.on('error', (error) =>
        reject(
          error instanceof BrokerError
            ? error
            : unreachable(`cannot reach ${url}: ${error.message}`),
        ),
      );
      req.end(data);
    });

  return {
    /** The broker's protocol and version; needs no credential. */
    hello: () => request('GET', '/node/v1/hello'),
    /** @param {any} info */
    join: (info) => request('POST', '/node/v1/join', info),
    /** @param {any} info @returns {Promise<string>} */
    register: async (info) => {
      const r = await request('POST', '/node/v1/register', info);
      settings = r.settings;
      return r.nodeId;
    },
    /** The job settings the broker sent at register. */
    settings: () => settings,
    /** @param {string} _nodeId @param {number} capacity */
    lease: async (_nodeId, capacity) =>
      (await request('POST', '/node/v1/lease', { capacity })).jobs,
    /** @param {string} _nodeId @param {{ id: string, epoch: number }[]} leases */
    heartbeat: (_nodeId, leases) => request('POST', '/node/v1/heartbeat', { leases }),
    /** @param {string} _nodeId @param {string} jobId @param {number} epoch @param {any} result */
    complete: async (_nodeId, jobId, epoch, result) => {
      await request('POST', '/node/v1/complete', { jobId, epoch, result });
    },
    /** @param {string} _nodeId @param {string} jobId @param {number} epoch @param {string} error @param {any} [usage] */
    fail: async (_nodeId, jobId, epoch, error, usage) => {
      await request('POST', '/node/v1/fail', { jobId, epoch, error, usage });
    },
  };
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/swarm/remote-server.test.mjs`
Expected: PASS. The git test clones with `--filter=blob:none` over HTTPS, so it also proves the exchange repo serves partial clones.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/remote/server.js swarm/remote/client.js tests/swarm/helpers/remote-broker.mjs tests/swarm/remote-server.test.mjs
git commit -m "feat(swarm): serve the node protocol and git over HTTPS to enrolled nodes"
```

---

### Task 6: HTTPS workspaces

**Files:**
- Modify: `swarm/node/workspace.js`
- Modify: `tests/swarm/workspace.test.mjs`

**Interfaces:**
- Consumes: phase 1's `createWorkspace`.
- Produces, used by Task 7: `createWorkspace` takes three optional settings; without them it behaves exactly as before.
  - `gitConfig: [key, value][]`: passed to every git call the workspace makes (through `GIT_CONFIG_COUNT`, so nothing appears on a command line). After the first clone it is written, by Node and not by `git config`, to `<cache>/superswarm-credentials.config`: created mode 0600 through a temporary file and a rename, so the credential is never in argv, in a `GitError`, or in a file anyone else can read. The cache's own config gets one `include.path` naming that file. Git commands an agent runs in a worktree read the same config, so they can fetch missing blobs from the broker too.
  - `configText(entries) → string`, exported: the git config file text for `[key, value]` pairs, values quoted.
  - `gitEnv: Record<string, string>`: extra environment for the workspace's own git calls (a remote node sets `GIT_SSL_CAINFO`, which outranks git config).
  - `pushUrl(ref) → string`: where `push` sends `HEAD:<ref>` instead of `origin`.
  - `pushRef(ref) → string` (default: the ref itself): the ref name `push` writes; a remote node maps a job's result ref to its upload ref.
  - `pushRetryMs` (default 0) and `retryDelaysMs`: for that long, a push that fails for any reason except a 4xx answer (the broker refused it: a lost lease, say) is tried again, so a short broker outage does not throw away finished work.

- [ ] **Step 1: Write the failing test**

Replace the whole of `tests/swarm/workspace.test.mjs` with:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, gitOut } from '../../swarm/git.js';
import { ensureExchange, fetchBase, createRunRefs, jobRef } from '../../swarm/exchange.js';
import { createWorkspace, repoKeyFor } from '../../swarm/node/workspace.js';
import { makeRepo, writeFile, commitAll, tmpDir } from './helpers/git-fixture.mjs';

const fixture = async () => {
  const repo = await makeRepo();
  const swarmDir = path.join(repo, '.swarm');
  const exchange = await ensureExchange({ repoRoot: repo, swarmDir });
  const base = await fetchBase({ exchange, repoRoot: repo, runId: 'r1' });
  await createRunRefs({ exchange, runId: 'r1', baseSha: base, epicSlug: 'main' });
  const originUrl = pathToFileURL(exchange).href;
  const ws = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
  });
  return { exchange, base, ws };
};

test('prepare checks out the sha with an ignored scratch directory', async () => {
  const { base, ws } = await fixture();
  const { dir, scratch } = await ws.prepare('job_1', base);
  assert.equal(await ws.head(dir), base);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), 'hello\n');
  assert.equal(scratch, path.join(dir, '.superagent', 'swarm', 'job_1'));
  fs.writeFileSync(path.join(scratch, 'brief.md'), 'brief');
  assert.equal(await gitOut(dir, ['status', '--porcelain']), '', 'scratch is ignored');
  assert.ok(fs.existsSync(path.join(ws.cachePath, 'HEAD')));
});

test('commits pushed from a worktree land on the job ref', async () => {
  const { exchange, base, ws } = await fixture();
  const { dir } = await ws.prepare('job_2', base);
  writeFile(dir, 'src/a.js', 'a\n');
  const head = await commitAll(dir, 'task');
  await ws.push(dir, jobRef('r1', 'job_2', 1));
  assert.equal(await gitOut(exchange, ['rev-parse', jobRef('r1', 'job_2', 1)]), head);
  await ws.remove('job_2');
  assert.equal(fs.existsSync(dir), false);
  const list = await gitOut(ws.cachePath, ['worktree', 'list']);
  assert.ok(!list.includes('job_2'));
});

test('concurrent prepares on one cache do not collide', async () => {
  const { base, ws } = await fixture();
  const dirs = await Promise.all(['a', 'b', 'c', 'd'].map((id) => ws.prepare(`job_${id}`, base)));
  assert.equal(new Set(dirs.map((d) => d.dir)).size, 4);
  for (const { dir } of dirs) assert.equal(await ws.head(dir), base);
});

test('prepare can check out a commit pushed by another job', async () => {
  const { base, ws } = await fixture();
  const one = await ws.prepare('job_x', base);
  writeFile(one.dir, 'x.txt', 'x\n');
  const head = await commitAll(one.dir, 'x');
  await ws.push(one.dir, jobRef('r1', 'job_x', 1));
  await ws.remove('job_x');
  const two = await ws.prepare('job_y', head);
  assert.equal(fs.readFileSync(path.join(two.dir, 'x.txt'), 'utf8'), 'x\n');
  await git(two.dir, ['status']);
});

test('a remote workspace keeps its git config private and pushes to the job URL', async () => {
  const { exchange, base } = await fixture();
  const originUrl = pathToFileURL(exchange).href;
  // A second bare repo stands in for the broker's per-job push URL.
  const pushTarget = path.join(tmpDir('swarm-push'), 'push.git');
  await git(path.dirname(pushTarget), ['clone', '-q', '--bare', exchange, pushTarget]);
  const pushed = [];
  const home = tmpDir('swarm-home');
  const options = {
    home,
    originUrl,
    repoKey: repoKeyFor(originUrl),
    gitConfig: [['http.https://broker.test/.extraHeader', 'Authorization: Bearer node_1.secret']],
    gitEnv: { SUPERSWARM_TEST_MARKER: '1' },
    pushUrl: (ref) => {
      pushed.push(ref);
      return pathToFileURL(pushTarget).href;
    },
  };
  const ws = createWorkspace(options);
  const { dir } = await ws.prepare('job_r', base);
  assert.equal(
    await gitOut(ws.cachePath, ['config', 'http.https://broker.test/.extraHeader']),
    'Authorization: Bearer node_1.secret',
  );
  // The secret lives only in a private file the config includes, never in argv.
  const creds = path.join(ws.cachePath, 'superswarm-credentials.config');
  assert.equal(fs.statSync(creds).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(path.join(ws.cachePath, 'config'), 'utf8').includes('secret'));
  assert.ok(fs.readFileSync(creds, 'utf8').includes('node_1.secret'));
  // A restarted node rewrites the file without including it twice.
  await createWorkspace(options).prepare('job_2', base);
  assert.deepEqual(
    (await gitOut(ws.cachePath, ['config', '--get-all', 'include.path'])).split('\n'),
    ['superswarm-credentials.config'],
  );
  writeFile(dir, 'r.txt', 'r\n');
  const head = await commitAll(dir, 'r');
  const ref = jobRef('r1', 'job_r', 2);
  await ws.push(dir, ref);
  assert.deepEqual(pushed, [ref]);
  assert.equal(await gitOut(pushTarget, ['rev-parse', ref]), head);
  assert.equal(
    (await git(exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true })).code,
    1,
  );
});

test('a push the broker cannot take yet is retried; a 4xx refusal is not', async () => {
  const { exchange, base } = await fixture();
  const originUrl = pathToFileURL(exchange).href;
  const target = path.join(tmpDir('swarm-push-later'), 'push.git');
  let tries = 0;
  const ws = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
    pushUrl: () => {
      tries += 1;
      return pathToFileURL(target).href;
    },
    pushRetryMs: 60_000,
    retryDelaysMs: [20],
  });
  const { dir } = await ws.prepare('job_p', base);
  writeFile(dir, 'p.txt', 'p\n');
  const head = await commitAll(dir, 'p');
  const ref = jobRef('r1', 'job_p', 1);
  // The target appears only after the first attempts fail, like a broker coming back.
  setTimeout(() => void git(path.dirname(target), ['init', '-q', '--bare', target]), 100);
  await ws.push(dir, ref);
  assert.ok(tries > 1);
  assert.equal(await gitOut(target, ['rev-parse', ref]), head);

  // A broker that answers 4xx (a lost lease, say) is not asked again.
  const refusing = http.createServer((req, res) => {
    res.writeHead(409, { 'content-type': 'text/plain' });
    res.end('superswarm: the lease is gone\n');
  });
  await new Promise((resolve) => refusing.listen(0, '127.0.0.1', resolve));
  let refusals = 0;
  const refused = createWorkspace({
    home: tmpDir('swarm-home'),
    originUrl,
    repoKey: repoKeyFor(originUrl),
    pushUrl: () => {
      refusals += 1;
      return `http://127.0.0.1:${refusing.address().port}/git/push/job_p/1/exchange.git`;
    },
    pushRetryMs: 60_000,
    retryDelaysMs: [20],
  });
  const second = await refused.prepare('job_q', base);
  writeFile(second.dir, 'q.txt', 'q\n');
  await commitAll(second.dir, 'q');
  const started = Date.now();
  try {
    await assert.rejects(refused.push(second.dir, jobRef('r1', 'job_q', 1)), /409/);
  } finally {
    refusing.close();
  }
  assert.equal(refusals, 1, 'a refusal is final');
  assert.ok(Date.now() - started < 30_000);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/workspace.test.mjs`
Expected: FAIL. The cache has no `superswarm-credentials.config`, and `pushRetryMs` is ignored.

- [ ] **Step 3: Implement**

Replace the whole of `swarm/node/workspace.js` with:

```js
// @ts-check
/**
 * A node's view of a repository: one partial-clone cache of the exchange
 * repo, and one worktree per job. The local node reaches the exchange over
 * file://; a remote node over HTTPS, with `gitConfig` (its credential
 * header and the broker's certificate) set for every git call and kept in
 * a private file the cache's config includes, so git commands an agent
 * runs in a worktree can fetch missing objects too. The values never go
 * on a command line. `gitEnv` adds variables to the node's own git
 * calls (a remote node points GIT_SSL_CAINFO, which outranks the config, at
 * the broker's certificate). A remote node pushes each result to its own
 * job's URL (`pushUrl`), which the broker checks against the lease; a push
 * the broker could not be reached for is retried for up to `pushRetryMs`
 * (a 4xx answer, such as a lost lease, is final).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitOut } from '../git.js';

export const repoKeyFor = (/** @type {string} */ originUrl) =>
  crypto.createHash('sha256').update(originUrl).digest('hex').slice(0, 16);

const EXCLUDE_LINE = '/.superagent/swarm/';
const CREDENTIALS_FILE = 'superswarm-credentials.config';

/** A git config value, quoted. @param {string} v */
const quote = (v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * `section.sub.section.name` entries as git config file text.
 * @param {[string, string][]} entries
 */
export const configText = (entries) =>
  entries
    .map(([key, value]) => {
      const first = key.indexOf('.');
      const last = key.lastIndexOf('.');
      const section = key.slice(0, first);
      const sub = first === last ? null : key.slice(first + 1, last);
      const head = sub === null ? `[${section}]` : `[${section} ${quote(sub)}]`;
      return `${head}\n\t${key.slice(last + 1)} = ${quote(value)}\n`;
    })
    .join('');

/**
 * @param {{ home: string, originUrl: string, repoKey: string, gitConfig?: [string, string][], gitEnv?: Record<string, string>, pushUrl?: (ref: string) => string, pushRef?: (ref: string) => string, pushRetryMs?: number, retryDelaysMs?: number[] }} o
 */
export const createWorkspace = ({
  home,
  originUrl,
  repoKey,
  gitConfig = [],
  gitEnv = {},
  pushUrl,
  pushRef = (ref) => ref,
  pushRetryMs = 0,
  retryDelaysMs = [1000, 2000, 5000, 10_000, 30_000],
}) => {
  const cachePath = path.join(home, 'cache', `${repoKey}.git`);
  const worktrees = path.join(home, 'worktrees');
  /** @type {Record<string, string>} */
  const env = {
    ...gitEnv,
    ...(gitConfig.length
      ? {
          GIT_CONFIG_COUNT: String(gitConfig.length),
          ...Object.fromEntries(
            gitConfig.flatMap(([k, v], i) => [
              [`GIT_CONFIG_KEY_${i}`, k],
              [`GIT_CONFIG_VALUE_${i}`, v],
            ]),
          ),
        }
      : {}),
  };
  /** git with this workspace's config. @param {string} cwd @param {string[]} args @param {{ allowFail?: boolean }} [o] */
  const g = (cwd, args, o = {}) => git(cwd, args, { ...o, env });

  /** @type {Promise<unknown>} */
  let chain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  /** @type {Promise<void> | null} */
  let ready = null;
  const ensureCache = () =>
    (ready ??= (async () => {
      if (!fs.existsSync(path.join(cachePath, 'HEAD'))) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        await g(path.dirname(cachePath), [
          'clone',
          '-q',
          '--bare',
          '--filter=blob:none',
          '--no-tags',
          originUrl,
          cachePath,
        ]);
      }
      if (gitConfig.length) {
        // Written private from the start (mode on create, then an atomic rename).
        const file = path.join(cachePath, CREDENTIALS_FILE);
        fs.rmSync(`${file}.tmp`, { force: true });
        fs.writeFileSync(`${file}.tmp`, configText(gitConfig), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
        const included = (
          await git(cachePath, ['config', '--get-all', 'include.path'], { allowFail: true })
        ).stdout.split('\n');
        if (!included.includes(CREDENTIALS_FILE))
          await git(cachePath, ['config', '--add', 'include.path', CREDENTIALS_FILE]);
      }
      const email = (
        await git(cachePath, ['config', 'user.email'], { allowFail: true })
      ).stdout.trim();
      if (!email) {
        await git(cachePath, ['config', 'user.name', 'superswarm']);
        await git(cachePath, ['config', 'user.email', 'superswarm@localhost']);
      }
      const exclude = path.join(cachePath, 'info', 'exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      const text = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!text.split('\n').includes(EXCLUDE_LINE))
        fs.appendFileSync(exclude, `\n${EXCLUDE_LINE}\n`);
    })().catch((error) => {
      ready = null;
      throw error;
    }));

  const dirFor = (/** @type {string} */ jobId) => path.join(worktrees, jobId);

  const removeUnlocked = async (/** @type {string} */ jobId) => {
    const dir = dirFor(jobId);
    await g(cachePath, ['worktree', 'remove', '--force', dir], { allowFail: true });
    fs.rmSync(dir, { recursive: true, force: true });
    await git(cachePath, ['worktree', 'prune'], { allowFail: true });
  };

  return {
    cachePath,
    /** @param {string} jobId @param {string} sha */
    prepare: (jobId, sha) =>
      serial(async () => {
        await ensureCache();
        await g(cachePath, ['fetch', '-q', '--no-tags', 'origin', sha]);
        const dir = dirFor(jobId);
        if (fs.existsSync(dir)) await removeUnlocked(jobId);
        fs.mkdirSync(worktrees, { recursive: true });
        await g(cachePath, ['worktree', 'add', '-q', '--detach', dir, sha]);
        const scratch = path.join(dir, '.superagent', 'swarm', jobId);
        fs.mkdirSync(scratch, { recursive: true });
        return { dir, scratch };
      }),
    head: (/** @type {string} */ dir) => gitOut(dir, ['rev-parse', 'HEAD']),
    push: async (/** @type {string} */ dir, /** @type {string} */ ref) => {
      const end = Date.now() + pushRetryMs;
      for (let i = 0; ; i += 1) {
        try {
          await g(dir, [
            'push',
            '-q',
            '--no-verify',
            pushUrl ? pushUrl(ref) : 'origin',
            `HEAD:${pushRef(ref)}`,
          ]);
          return;
        } catch (error) {
          const refused = /returned error: 4\d\d/.test(/** @type {any} */ (error)?.stderr ?? '');
          if (refused || Date.now() >= end) throw error;
          await new Promise((r) =>
            setTimeout(r, retryDelaysMs[Math.min(i, retryDelaysMs.length - 1)]),
          );
        }
      }
    },
    remove: (/** @type {string} */ jobId) => serial(() => removeUnlocked(jobId)),
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/workspace.test.mjs tests/swarm/jobs.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/node/workspace.js tests/swarm/workspace.test.mjs
git commit -m "feat(swarm): let a workspace carry git config and push to a per-job URL"
```

---

### Task 7: The remote node: join and run

**Files:**
- Create: `swarm/remote/node.js`
- Modify: `swarm/node/daemon.js`
- Modify: `tests/swarm/daemon.test.mjs`
- Test: `tests/swarm/remote-node.test.mjs`

**Interfaces:**
- Consumes: Task 1 (`readToken`), Task 5 (`createRemoteClient`, `fetchPeerCert`, `BrokerError`), Task 6 (workspace settings); phase 1's `createNodeDaemon`, `runJob`, `createSemaphore`, `repoKeyFor`, `packageVersion`.
- Produces, used by Tasks 8, 9 and 10:
  - `profileMachine() → { hostname, platform, cpus, memoryGb, suggestedJobs, suggestedVerify }`; `suggestedJobs` is `min(4, max(1, floor(cpus / 2)))`.
  - `joinBroker({ token, home, name, maxAgentJobs, maxVerify, runner?, opencode?, replace? }) → { enrollment, file }`: reads the token, fetches the broker's certificate and refuses (before sending the token) unless its fingerprint is the token's; calls `join` (passing `replace`); removes any saved enrollment whose node the broker `replaced`, wherever it pointed; saves the enrollment `{ url, fingerprint, nodeId, credential, name, maxAgentJobs, maxVerify, runner, opencode, joinedAt }` and the certificate under `<home>/enrollments/` (mode 0600), replacing any earlier enrollment for the same URL.
  - `readEnrollments(home) → Enrollment[]`; `certFileFor(home, enrollment) → path`.
  - `runRemoteNode({ enrollment, home, runnerFactory, log, retryMs?, signal? }) → { stop, done, nodeId }`. It registers first, retrying every `retryMs` (logging once) while the broker is unreachable, then builds an HTTPS workspace (`origin` = `<url>/git/exchange.git`, push URL per job and its upload ref, the credential header and pinned certificate in git config and `GIT_SSL_CAINFO`), a runner from `runnerFactory({ runner, opencode })`, and the phase 1 daemon with the broker's job settings. The workspace retries a push for up to 10 minutes. `done` settles with `'stopped'` after `stop()` or `signal`, or with the broker's message when it answers 401 (revoked) or 426 (upgrade); either ends the node.
  - The phase 1 daemon gains `deliverForMs` (default 10 minutes) and `retryDelaysMs`. A finished job's `complete`, or a failed job's `fail`, that throws a `retryable` error is sent again until it is delivered, the daemon stops, the lease is lost, or the time is up. When a result cannot be delivered, the daemon reports a failure `could not deliver the result: …` that carries the result's `usage`, so the budget still counts the spend.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/remote-node.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitOut } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { signToken } from '../../swarm/remote/tokens.js';
import { ensureCert, fingerprintOf } from '../../swarm/remote/tls.js';
import {
  joinBroker,
  readEnrollments,
  certFileFor,
  runRemoteNode,
  profileMachine,
} from '../../swarm/remote/node.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

const until = async (what, check, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('profileMachine suggests between 1 and 4 agent slots', () => {
  const p = profileMachine();
  assert.ok(p.cpus >= 1);
  assert.ok(p.suggestedJobs >= 1 && p.suggestedJobs <= 4);
  assert.ok(p.suggestedVerify >= 1);
  assert.equal(typeof p.hostname, 'string');
});

test('joining pins the certificate and saves a private enrollment', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment, file } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 2,
    maxVerify: 1,
  });
  assert.equal(enrollment.url, b.url);
  assert.equal(enrollment.fingerprint, b.fingerprint);
  assert.equal(enrollment.runner, 'opencode');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(
    fingerprintOf(fs.readFileSync(certFileFor(home, enrollment), 'utf8')),
    b.fingerprint,
  );
  assert.deepEqual(
    readEnrollments(home).map((e) => e.name),
    ['n1'],
  );
  assert.equal(b.store.get('SELECT name FROM nodes WHERE id = ?', enrollment.nodeId).name, 'n1');
  const again = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1b',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  assert.deepEqual(
    readEnrollments(home).map((e) => e.name),
    ['n1b'],
    'joining again replaces the enrollment',
  );
  assert.notEqual(again.enrollment.nodeId, enrollment.nodeId);
  await assert.rejects(
    joinBroker({ token: `${b.invite()}x`, home, name: 'n2', maxAgentJobs: 1, maxVerify: 1 }),
    /not issued by this broker/,
  );
});

test('a node refuses a broker whose certificate is not the one in the token', async (t) => {
  const b = await remoteBroker(t);
  const other = ensureCert(tmpDir('swarm-tls-other'), ['127.0.0.1']);
  const inv = b.scheduler.createInvite({ ttlMs: 60_000, uses: 1 });
  const token = signToken(b.secret, {
    v: 1,
    id: inv.id,
    url: b.url,
    fp: other.fingerprint,
    exp: Date.now() + 60_000,
  });
  const home = tmpDir('swarm-node-home');
  await assert.rejects(
    joinBroker({ token, home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 }),
    /intercepting the connection; not joining/,
  );
  assert.deepEqual(readEnrollments(home), []);
  assert.equal(b.store.get('SELECT used FROM invites WHERE id = ?', inv.id).used, 0);
});

test('a remote node runs jobs over HTTPS and stops when it is revoked', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 2,
    maxVerify: 1,
  });
  const logs = [];
  const node = await runRemoteNode({
    enrollment,
    home,
    runnerFactory: createRunner,
    log: (m) => logs.push(m),
  });
  t.after(() => node.stop());
  assert.ok(logs.includes(`node n1 is working for ${b.url} (2 agent slot(s))`));
  await until('both tasks to be implemented', () => b.results.filter((r) => r.ref).length === 2);
  const jobs = b.store.all(
    "SELECT id, lease_epoch, status, lease_node FROM jobs WHERE kind = 'IMPLEMENT' ORDER BY id",
  );
  for (const job of jobs) {
    assert.equal(job.status, 'DONE');
    assert.equal(job.lease_node, enrollment.nodeId);
    const files = await gitOut(b.exchange, [
      'ls-tree',
      '--name-only',
      jobRef('r1', job.id, job.lease_epoch),
    ]);
    assert.ok(
      files.split('\n').some((f) => f === 'a.js' || f === 'b.js'),
      files,
    );
  }
  assert.ok(
    b.store.get("SELECT spent_tokens FROM runs WHERE id = 'r1'").spent_tokens > 0,
    'usage was reported',
  );
  const cacheDir = path.join(home, 'cache', fs.readdirSync(path.join(home, 'cache'))[0]);
  assert.doesNotMatch(fs.readFileSync(path.join(cacheDir, 'config'), 'utf8'), /Bearer/);
  assert.match(
    fs.readFileSync(path.join(cacheDir, 'superswarm-credentials.config'), 'utf8'),
    /extraHeader = "Authorization: Bearer node_/,
  );

  b.scheduler.revokeNode('n1');
  const reason = await Promise.race([
    node.done,
    new Promise((r) => setTimeout(() => r('still running'), 10000)),
  ]);
  assert.match(reason, /no longer accepts this node/);
});

test('a node that cannot reach its broker waits, and can be stopped while waiting', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const { enrollment } = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  await b.closeRemote();
  const logs = [];
  const controller = new AbortController();
  const starting = runRemoteNode({
    enrollment,
    home,
    runnerFactory: createRunner,
    log: (m) => logs.push(m),
    retryMs: 50,
    signal: controller.signal,
  });
  await until('the node to report the broker missing', () =>
    logs.some((l) => l.startsWith(`waiting for the broker at ${b.url}`)),
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(logs.filter((l) => l.startsWith('waiting')).length, 1, 'said once');
  controller.abort();
  const node = await starting;
  assert.equal(await node.done, 'stopped');
  assert.equal(fs.existsSync(path.join(home, 'cache')), false, 'nothing was set up');
});

test("after the broker certificate changes, join --replace takes the old node's place", async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  const first = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  // An enrollment left from an older address of this broker, as after a re-invite.
  const stale = { ...first.enrollment, url: 'https://127.0.0.1:1' };
  fs.writeFileSync(path.join(home, 'enrollments', 'stale.json'), JSON.stringify(stale));
  await assert.rejects(
    joinBroker({ token: b.invite(), home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 }),
    /--replace/,
  );
  const second = await joinBroker({
    token: b.invite(),
    home,
    name: 'n1',
    maxAgentJobs: 1,
    maxVerify: 1,
    replace: true,
  });
  assert.deepEqual(
    readEnrollments(home).map((e) => e.nodeId),
    [second.enrollment.nodeId],
  );
  assert.equal(
    b.store.get('SELECT status FROM nodes WHERE id = ?', first.enrollment.nodeId).status,
    'REVOKED',
  );
});
```

Edit `tests/swarm/daemon.test.mjs`:

1. Replace:

   ```js
     assert.equal(jobStatus()[0].status, 'LEASED', 'left for the reaper or restart recovery');
   });
   ```

   with:

   ```js
     assert.equal(jobStatus()[0].status, 'LEASED', 'left for the reaper or restart recovery');
   });

   const unreachable = () => Object.assign(new Error('cannot reach the broker'), { retryable: true });

   test('a result the broker cannot be reached for is retried until it is delivered', async () => {
     const { client, jobStatus } = setup(1);
     let downFor = 3;
     const flaky = {
       ...client,
       complete: async (...a) => {
         if (downFor-- > 0) throw unreachable();
         return client.complete(...a);
       },
     };
     const daemon = daemonFor(flaky, async () => ({ outcome: 'done' }), { retryDelaysMs: [5] });
     await daemon.start();
     await until(() => jobStatus()[0].status === 'DONE');
     assert.equal(jobStatus()[0].infra_retries, 0, 'not re-run');
     await daemon.stop();
   });

   test('a result that cannot be delivered still reports what the job spent', async () => {
     const { client, store } = setup(1);
     const refusing = {
       ...client,
       complete: async () => {
         throw Object.assign(new Error('refused'), { status: 400 });
       },
     };
     const usage = { model: 'm', inputTokens: 7, outputTokens: 3, costUsd: 0.5 };
     const daemon = daemonFor(refusing, async () => ({ outcome: 'done', usage }));
     await daemon.start();
     await until(() => store.get('SELECT spent_micros FROM runs').spent_micros >= 500000);
     await daemon.stop();
   });
   ```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/swarm/remote-node.test.mjs tests/swarm/daemon.test.mjs`
Expected: FAIL. `swarm/remote/node.js` does not exist, and the daemon drops a result it cannot deliver.

- [ ] **Step 3: Implement**

Edit `swarm/node/daemon.js`:

1. Replace:

   ```js
    * deadline, renew leases on a heartbeat, and report results. A job whose
    * lease the broker no longer recognises is aborted and its result dropped.
    */
   ```

   with:

   ```js
    * deadline, renew leases on a heartbeat, and report results. A job whose
    * lease the broker no longer recognises is aborted and its result dropped.
    * A report the broker could not be reached for (an error marked
    * `retryable`) is retried for up to `deliverForMs` while the job is still
    * this node's; a result that never arrives is reported as a failure that
    * still carries what the job spent.
    */
   ```

2. Replace:

   ```js
    *   log?: (msg: string) => void,
    *   now?: () => number,
    * }} o
    */
   ```

   with:

   ```js
    *   log?: (msg: string) => void,
    *   now?: () => number,
    *   deliverForMs?: number,
    *   retryDelaysMs?: number[],
    * }} o
    */
   ```

3. Replace:

   ```js
     log = () => {},
     now = Date.now,
   }) => {
     /** @type {Map<string, { job: Lease, controller: AbortController, timer: ReturnType<typeof setTimeout> }>} */
   ```

   with:

   ```js
     log = () => {},
     now = Date.now,
     deliverForMs = 10 * 60_000,
     retryDelaysMs = [1000, 2000, 5000, 10_000, 30_000],
   }) => {
     /** @type {Map<string, { job: Lease, controller: AbortController, timer: ReturnType<typeof setTimeout> }>} */
   ```

4. Replace:

   ```js
     const running = new Set();

     /** @param {any} job */
     const launch = (job) => {
   ```

   with:

   ```js
     const running = new Set();

     /**
      * Send a report, retrying while the broker cannot be reached.
      * @param {() => Promise<void>} send @param {AbortController} controller
      */
     const deliver = async (send, controller) => {
       const end = now() + deliverForMs;
       for (let i = 0; ; i += 1) {
         try {
           return await send();
         } catch (error) {
           const lost = controller.signal.aborted && controller.signal.reason !== 'deadline';
           if (!(/** @type {any} */ (error)?.retryable) || stopped || lost || now() >= end)
             throw error;
           if (i === 0)
             log(`cannot reach the broker (${/** @type {Error} */ (error).message}); retrying`);
           await new Promise((r) =>
             setTimeout(r, retryDelaysMs[Math.min(i, retryDelaysMs.length - 1)]),
           );
         }
       }
     };

     /** @param {any} job */
     const launch = (job) => {
   ```

5. Replace:

   ```js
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
   ```

   with:

   ```js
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
             log(`could not deliver the result of job ${job.id}: ${message}`);
             // The broker may never see the result: at least count what it spent.
             await reportFailure(`could not deliver the result: ${message}`, result?.usage);
           }
         } finally {
           clearTimeout(timer);
   ```

Create `swarm/remote/node.js`:

```js
// @ts-check
/**
 * The remote node: joining a broker with a join token, the saved
 * enrollment, and the loop that leases and runs jobs over HTTPS.
 * An enrollment lives in `<home>/enrollments/<key>.json` (mode 0600)
 * with the broker's pinned certificate beside it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRemoteClient, fetchPeerCert, BrokerError } from './client.js';
import { readToken } from './tokens.js';
import { createNodeDaemon } from '../node/daemon.js';
import { createWorkspace, repoKeyFor } from '../node/workspace.js';
import { runJob } from '../node/jobs.js';
import { createSemaphore } from '../semaphore.js';
import { uploadRef } from './git-http.js';
import { packageVersion } from '../paths.js';

/**
 * @typedef {{
 *   url: string, fingerprint: string, nodeId: string, credential: string, name: string,
 *   maxAgentJobs: number, maxVerify: number,
 *   runner: string, opencode: { url: string | null, headers: Record<string, string> },
 *   joinedAt: number,
 * }} Enrollment
 */

/** What this machine offers, and the agent-job slots to suggest. */
export const profileMachine = () => {
  const cpus = os.availableParallelism();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    cpus,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    suggestedJobs: Math.max(1, Math.min(4, Math.floor(cpus / 2))),
    suggestedVerify: Math.max(1, Math.floor(cpus / 2)),
  };
};

const enrollmentsDir = (/** @type {string} */ home) => path.join(home, 'enrollments');
const keyFor = (/** @type {string} */ url, /** @type {string} */ fingerprint) =>
  crypto.createHash('sha256').update(`${url} ${fingerprint}`).digest('hex').slice(0, 12);
/** @param {string} home @param {Enrollment} e */
export const certFileFor = (home, e) =>
  path.join(enrollmentsDir(home), `${keyFor(e.url, e.fingerprint)}.cert.pem`);

/** Every enrollment saved under `home`. @param {string} home @returns {Enrollment[]} */
export const readEnrollments = (home) => {
  const dir = enrollmentsDir(home);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
};

/** @param {string} home @param {Enrollment} e */
const forgetEnrollment = (home, e) => {
  const key = keyFor(e.url, e.fingerprint);
  fs.rmSync(path.join(enrollmentsDir(home), `${key}.json`), { force: true });
  fs.rmSync(path.join(enrollmentsDir(home), `${key}.cert.pem`), { force: true });
};

/** @param {string} home @param {Enrollment} e @param {string} cert */
const saveEnrollment = (home, e, cert) => {
  const dir = enrollmentsDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Joining a broker again replaces the earlier enrollment for its URL.
  for (const old of readEnrollments(home).filter((x) => x.url === e.url))
    forgetEnrollment(home, old);
  const file = path.join(dir, `${keyFor(e.url, e.fingerprint)}.json`);
  fs.writeFileSync(certFileFor(home, e), cert, { mode: 0o600 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(e, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return file;
};

/** The pinned certificate of an enrollment. @param {string} home @param {Enrollment} e */
const certOf = (home, e) => fs.readFileSync(certFileFor(home, e), 'utf8');

/**
 * Join the broker a token names: check the certificate it presents against
 * the token's fingerprint, trade the token for a node credential, save it.
 * With `replace`, the broker revokes a node already joined under this name
 * (after its certificate changed, say) and this machine forgets that
 * node's saved enrollment.
 * @param {{ token: string, home: string, name: string, maxAgentJobs: number, maxVerify: number, runner?: string, opencode?: { url: string | null, headers?: Record<string, string> }, replace?: boolean }} o
 * @returns {Promise<{ enrollment: Enrollment, file: string }>}
 */
export const joinBroker = async ({
  token,
  home,
  name,
  maxAgentJobs,
  maxVerify,
  runner = 'opencode',
  opencode = { url: null },
  replace = false,
}) => {
  const payload = readToken(token);
  const url = payload.url.replace(/\/+$/, '');
  const peer = await fetchPeerCert(url);
  if (peer.fingerprint !== payload.fp) {
    throw new Error(
      `the broker at ${url} presented certificate ${peer.fingerprint}, but the token is for ${payload.fp}. ` +
        'Something between you and the broker may be intercepting the connection; not joining.',
    );
  }
  const client = createRemoteClient({ url, cert: peer.cert, fingerprint: payload.fp });
  const r = await client.join({
    token,
    name,
    maxAgentJobs,
    maxVerify,
    versions: { superswarm: packageVersion(), node: process.version },
    replace,
  });
  /** @type {Enrollment} */
  const enrollment = {
    url,
    fingerprint: payload.fp,
    nodeId: r.nodeId,
    credential: r.credential,
    name,
    maxAgentJobs,
    maxVerify,
    runner,
    opencode: { url: opencode.url ?? null, headers: opencode.headers ?? {} },
    joinedAt: Date.now(),
  };
  const replaced = new Set(r.replaced ?? []);
  const dir = enrollmentsDir(home);
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith('.json')) continue;
    const old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!replaced.has(old.nodeId)) continue;
    fs.rmSync(path.join(dir, f), { force: true });
    fs.rmSync(certFileFor(home, old), { force: true });
  }
  return { enrollment, file: saveEnrollment(home, enrollment, peer.cert) };
};

/** The job's id and epoch from its result ref. @param {string} ref */
const jobOfRef = (ref) => {
  const m = ref.match(/^refs\/swarm\/([^/]+)\/j\/([^/]+)\/(\d+)$/);
  if (!m) throw new Error(`not a job ref: ${ref}`);
  return { runId: m[1], jobId: m[2], epoch: m[3] };
};

/**
 * Run this node for one enrollment until `stop()` or `signal` (`done` then
 * settles with 'stopped'), or until the broker says the node was revoked
 * or must be upgraded (`done` settles with the reason). While the broker
 * cannot be reached, it waits and retries every `retryMs`.
 * @param {{ enrollment: Enrollment, home: string, runnerFactory: (swarm: any) => { run: (req: any) => Promise<any> }, log?: (msg: string) => void, retryMs?: number, signal?: AbortSignal }} o
 */
export const runRemoteNode = async ({
  enrollment: e,
  home,
  runnerFactory,
  log = () => {},
  retryMs = 5000,
  signal,
}) => {
  const client = createRemoteClient({
    url: e.url,
    cert: certOf(home, e),
    fingerprint: e.fingerprint,
    nodeId: e.nodeId,
    credential: e.credential,
  });
  const info = {
    maxAgentJobs: e.maxAgentJobs,
    maxVerify: e.maxVerify,
    versions: { superswarm: packageVersion(), node: process.version },
  };

  /** @type {(reason: string) => void} */
  let finish = () => {};
  /** @type {Promise<string>} */
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  let stopped = false;
  /** @type {ReturnType<typeof createNodeDaemon> | null} */
  let daemon = null;
  const stop = async (/** @type {string} */ reason = 'stopped') => {
    if (stopped) return;
    stopped = true;
    await daemon?.stop();
    finish(reason);
  };
  if (signal?.aborted) void stop('stopped');
  signal?.addEventListener('abort', () => void stop('stopped'), { once: true });
  /** A refusal that retrying will not fix ends the node. @param {unknown} error */
  const fatal = (error) => {
    if (error instanceof BrokerError && error.status === 401) {
      void stop(`the broker no longer accepts this node (revoked?): ${error.message}`);
      return true;
    }
    if (error instanceof BrokerError && error.status === 426) {
      void stop(error.message);
      return true;
    }
    return false;
  };
  /** @template {any[]} A @template R @param {(...a: A) => Promise<R>} fn */
  const guarded =
    (fn) =>
    /** @param {A} a */
    async (...a) => {
      try {
        return await fn(...a);
      } catch (error) {
        fatal(error);
        throw error;
      }
    };

  // Register before building anything: the broker sends the job settings.
  for (let reported = false; ;) {
    if (stopped) return { stop, done, nodeId: e.nodeId };
    try {
      await client.register(info);
      break;
    } catch (error) {
      if (fatal(error)) return { stop, done, nodeId: e.nodeId };
      if (!reported)
        log(`waiting for the broker at ${e.url}: ${/** @type {Error} */ (error).message}`);
      reported = true;
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  const settings = () => client.settings() ?? {};
  const auth = `Authorization: Bearer ${e.nodeId}.${e.credential}`;
  const workspace = createWorkspace({
    home,
    originUrl: `${e.url}/git/exchange.git`,
    repoKey: repoKeyFor(`${e.url} ${e.fingerprint}`),
    gitConfig: [
      [`http.${e.url}/.extraHeader`, auth],
      [`http.${e.url}/.sslCAInfo`, certFileFor(home, e)],
    ],
    gitEnv: { GIT_SSL_CAINFO: certFileFor(home, e) },
    pushUrl: (ref) => {
      const { jobId, epoch } = jobOfRef(ref);
      return `${e.url}/git/push/${jobId}/${epoch}/exchange.git`;
    },
    // The broker creates the result ref itself when it accepts the result.
    pushRef: (ref) => {
      const { runId, jobId, epoch } = jobOfRef(ref);
      return uploadRef(runId, jobId, Number(epoch));
    },
    // Finished work survives a broker restart: keep pushing while it is down.
    pushRetryMs: 10 * 60_000,
  });
  const runner = runnerFactory({ runner: e.runner, opencode: e.opencode });
  const ctx = {
    runner,
    workspace,
    get settings() {
      return settings();
    },
    verifySem: createSemaphore(e.maxVerify),
    agentName: (/** @type {string} */ key) => `${settings().agentsPrefix ?? ''}${key}`,
    setupCacheRoot: path.join(home, 'setup-cache'),
  };
  daemon = createNodeDaemon({
    client: {
      register: async () => e.nodeId,
      lease: guarded(client.lease),
      heartbeat: guarded(client.heartbeat),
      complete: guarded(client.complete),
      fail: guarded(client.fail),
    },
    info,
    maxAgentJobs: e.maxAgentJobs,
    heartbeatMs: settings().heartbeatMs ?? 30000,
    pollMs: settings().pollMs ?? 2000,
    execute: (job, signal) => runJob(job, /** @type {any} */ (ctx), signal),
    log,
  });
  if (!stopped) await daemon.start();
  log(`node ${e.name} is working for ${e.url} (${e.maxAgentJobs} agent slot(s))`);
  return { stop, done, nodeId: e.nodeId };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/remote-node.test.mjs tests/swarm/daemon.test.mjs`
Expected: PASS. In the fourth remote-node test a node joins, implements both tasks over HTTPS with the end-to-end fake runner, and stops when it is revoked.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/remote/node.js swarm/node/daemon.js tests/swarm/remote-node.test.mjs tests/swarm/daemon.test.mjs
git commit -m "feat(swarm): join a broker and work for it as a remote node"
```

---

### Task 8: Broker: invite, listener, nodes, revoke

**Files:**
- Modify: `swarm/broker/broker.js`
- Modify: `swarm/broker/http.js`
- Test: `tests/swarm/broker-remote.test.mjs`

**Interfaces:**
- Consumes: Task 2 (`ensureCert`), Task 1 (`ensureSecret`, `signToken`, `DEFAULT_PORT`), Task 3 (`createInvite`, `revokeNode`, `listNodes`), Task 5 (`startRemoteServer`); Task 7's `joinBroker` in the test.
- Produces, used by Task 10:
  - `defaultHost() → string`: the first non-internal IPv4 address, else `127.0.0.1`.
  - Broker methods:
    - `invite({ host?, port?, ttlMs = 24 h, uses = 1 }) → { url, fingerprint, expiresAt, uses, token, command }`. It listens first: on `host`, else the saved host, else `defaultHost()`; on `port`, else the saved port, else 7420 (0 picks a free port). A listener on another address is replaced; a certificate that does not name the host is made again (logged: earlier nodes must join again). The address is saved in `.swarm/remote.json`. `ttlMs` must be a number ≥ 0 and `uses` a whole number ≥ 1 (400). `command` is `npx github:taylorelley/superswarm join <url> --token <token>`.
    - `nodes() → listNodes()`, `revoke(idOrName)` (404 when nothing was revoked; wakes the scheduler), `remote() → { host, port, fingerprint } | null`.
    - The broker listens again on the saved address when it starts, and closes the listener on `stop()`. Remote nodes are sent `jobSettings()`: `verify`, `setup`, `setupCache`, `setupKeyFiles`, `protected`, `maxChangedFiles`, `gateRetries`, `planRounds`, `agentsPrefix` and `heartbeatMs` from this repository's settings.
    - `status().nodes` is now `listNodes()`.
  - Admin routes: `POST /api/invite` `{ host, port, ttlMs, uses }`, `GET /api/nodes` → `{ nodes, remote }`, `POST /api/nodes/<id-or-name>/revoke`.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/broker-remote.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSettings } from '../../core/config.js';
import { createBroker } from '../../swarm/broker/broker.js';
import { startHttp } from '../../swarm/broker/http.js';
import { readToken, verifyToken } from '../../swarm/remote/tokens.js';
import { fetchPeerCert } from '../../swarm/remote/client.js';
import { joinBroker } from '../../swarm/remote/node.js';
import { createRunner } from './helpers/fake-runner-module.mjs';
import { makeRepo, tmpDir } from './helpers/git-fixture.mjs';

const brokerFor = (repo) =>
  createBroker({
    repoRoot: repo,
    settings: resolveSettings({
      projectFile: { swarm: { verify: 'node -e "process.exit(0)"', home: tmpDir('swarm-home') } },
    }),
    runnerFactory: createRunner,
    tickMs: 50,
  });

test('an invite starts the node listener and signs a token for it', async (t) => {
  const repo = await makeRepo();
  const broker = await brokerFor(repo);
  t.after(() => broker.stop());
  assert.equal(broker.remote(), null, 'loopback only until the first invite');
  const r = await broker.invite({ host: '127.0.0.1', port: 0, ttlMs: 60_000, uses: 2 });
  assert.match(r.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(r.command, `npx github:taylorelley/superswarm join ${r.url} --token ${r.token}`);
  const payload = readToken(r.token);
  assert.equal(payload.url, r.url);
  assert.equal(payload.fp, r.fingerprint);
  const secret = fs.readFileSync(path.join(repo, '.swarm', 'secret'), 'utf8');
  assert.equal(verifyToken(secret, r.token, Date.now()).id, payload.id);
  assert.equal((await fetchPeerCert(r.url)).fingerprint, r.fingerprint);
  const port = Number(new URL(r.url).port);
  assert.deepEqual(broker.remote(), { host: '127.0.0.1', port, fingerprint: r.fingerprint });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'remote.json'), 'utf8')), {
    host: '127.0.0.1',
    port,
  });
  const second = await broker.invite({});
  assert.equal(second.url, r.url, 'a later invite reuses the address');
  await assert.rejects(broker.invite({ uses: 0 }), /uses must be a whole number/);
  await assert.rejects(broker.invite({ ttlMs: -1 }), /ttlMs must be a number/);
});

test('nodes that joined are listed and can be revoked; the listener survives a restart', async (t) => {
  const repo = await makeRepo();
  let broker = await brokerFor(repo);
  t.after(() => broker.stop());
  const r = await broker.invite({ host: '127.0.0.1', port: 0, ttlMs: 60_000, uses: 1 });
  await joinBroker({
    token: r.token,
    home: tmpDir('swarm-node-home'),
    name: 'box',
    maxAgentJobs: 1,
    maxVerify: 1,
  });
  assert.deepEqual(
    broker.nodes().map((n) => [n.name, n.status]),
    [['box', 'ONLINE']],
  );
  assert.throws(() => broker.revoke('ghost'), /no remote node ghost/);
  assert.deepEqual(broker.revoke('box'), { revoked: ['box'], requeued: 0 });
  assert.equal(broker.nodes()[0].status, 'REVOKED');

  await broker.stop();
  broker = await brokerFor(repo);
  assert.equal(
    `https://127.0.0.1:${broker.remote().port}`,
    r.url,
    'listening again on the same address',
  );
  assert.equal(
    (await fetchPeerCert(r.url)).fingerprint,
    r.fingerprint,
    'with the same certificate',
  );
});

test('the admin API offers invite, nodes and revoke', async (t) => {
  const repo = await makeRepo();
  const broker = await brokerFor(repo);
  t.after(() => broker.stop());
  const { server, port } = await startHttp({
    broker,
    token: 't',
    onShutdown: () => {},
    version: 'v',
  });
  t.after(() => server.close());
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const inv = await call('POST', '/api/invite', {
    host: '127.0.0.1',
    port: 0,
    ttlMs: 60_000,
    uses: 1,
  });
  assert.equal(inv.status, 200);
  assert.ok(inv.body.token);
  const nodes = await call('GET', '/api/nodes');
  assert.deepEqual(nodes.body.remote.host, '127.0.0.1');
  assert.ok(Array.isArray(nodes.body.nodes));
  const ghost = await call('POST', '/api/nodes/ghost/revoke');
  assert.equal(ghost.status, 404);
  assert.match(ghost.body.error, /no remote node ghost/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/broker-remote.test.mjs`
Expected: FAIL. `broker.remote` is not a function.

- [ ] **Step 3: Implement**

Edit `swarm/broker/broker.js`:

1. Replace:

   ```js
   import { createIntegrator } from './integrator.js';
   import { ensureSwarmDir, homeDir, packageVersion } from '../paths.js';

   /**
   ```

   with:

   ```js
   import { createIntegrator } from './integrator.js';
   import { ensureSwarmDir, homeDir, packageVersion } from '../paths.js';
   import { startRemoteServer } from '../remote/server.js';
   import { ensureCert } from '../remote/tls.js';
   import { ensureSecret, signToken } from '../remote/tokens.js';
   import { DEFAULT_PORT } from '../remote/protocol.js';

   /** This machine's first non-loopback IPv4 address, or 127.0.0.1. */
   export const defaultHost = () => {
     for (const list of Object.values(os.networkInterfaces())) {
       for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
     }
     return '127.0.0.1';
   };

   /**
   ```

2. Replace:

   ```js
       });
       await daemon.start();
     };
   ```

   with:

   ```js
       });
       await daemon.start();
     };

     /** The job settings a remote node gets at register: the repository's, not its own. */
     const jobSettings = () => ({
       verify: swarm.verify,
       setup: swarm.setup,
       setupCache: swarm.setupCache,
       setupKeyFiles: swarm.setupKeyFiles,
       protected: swarm.protected,
       maxChangedFiles: swarm.maxChangedFiles,
       gateRetries: swarm.gateRetries,
       planRounds: swarm.planRounds,
       agentsPrefix: settings.agents?.prefix ?? '',
       heartbeatMs: swarm.heartbeatMs,
     });

     const remoteFile = path.join(swarmDir, 'remote.json');
     /** @type {{ host: string, port: number, close: () => Promise<void>, fingerprint: string } | null} */
     let remote = null;
     /** Listen for remote nodes on `host:port`, replacing any earlier listener. @param {string} host @param {number} port */
     const listenRemote = async (host, port) => {
       if (remote && remote.host === host && remote.port === port) return remote;
       const tlsFiles = ensureCert(swarmDir, [host]);
       if (tlsFiles.created && remote)
         log('the broker certificate changed (new host): nodes that joined before must join again');
       await remote?.close();
       remote = null;
       const started = await startRemoteServer({
         scheduler,
         store,
         exchange,
         swarmDir,
         cert: tlsFiles.cert,
         key: tlsFiles.key,
         secret: ensureSecret(swarmDir),
         host,
         port,
         version: packageVersion(),
         jobSettings,
         onChange: () => onChange(),
         log,
         now,
       });
       remote = { host, port: started.port, close: started.close, fingerprint: tlsFiles.fingerprint };
       fs.writeFileSync(remoteFile, JSON.stringify({ host, port: started.port }));
       log(`listening for remote nodes on https://${host}:${started.port}`);
       return remote;
     };
     if (fs.existsSync(remoteFile)) {
       const saved = JSON.parse(fs.readFileSync(remoteFile, 'utf8'));
       await listenRemote(saved.host, saved.port).catch((error) =>
         log(`not listening for remote nodes: ${error.message}`),
       );
     }

     /**
      * A join token for remote nodes, listening first if needed.
      * @param {{ host?: string | null, port?: number | null, ttlMs?: number, uses?: number }} o
      */
     const invite = async ({ host, port, ttlMs = 24 * 3_600_000, uses = 1 }) => {
       checkAmounts({ ttlMs, uses }, '');
       if (!Number.isInteger(uses) || uses < 1)
         throw Object.assign(new Error('uses must be a whole number of at least 1'), { status: 400 });
       const saved =
         remote ??
         (fs.existsSync(remoteFile) ? JSON.parse(fs.readFileSync(remoteFile, 'utf8')) : null);
       const r = await listenRemote(
         host || saved?.host || defaultHost(),
         port ?? saved?.port ?? DEFAULT_PORT,
       );
       const { id, expiresAt } = scheduler.createInvite({ ttlMs, uses });
       const url = `https://${r.host.includes(':') ? `[${r.host}]` : r.host}:${r.port}`;
       const token = signToken(ensureSecret(swarmDir), {
         v: 1,
         id,
         url,
         fp: r.fingerprint,
         exp: expiresAt,
       });
       return {
         url,
         fingerprint: r.fingerprint,
         expiresAt,
         uses,
         token,
         command: `npx github:taylorelley/superswarm join ${url} --token ${token}`,
       };
     };
   ```

3. Replace:

   ```js
       status: () => ({
         runs: scheduler.status(),
         nodes: store.all('SELECT id, name, status, max_agent_jobs, last_seen_at FROM nodes'),
         activeJobs: daemon?.activeCount() ?? 0,
       }),
   ```

   with:

   ```js
       status: () => ({
         runs: scheduler.status(),
         nodes: scheduler.listNodes(),
         activeJobs: daemon?.activeCount() ?? 0,
       }),
   ```

4. Replace:

   ```js
         return { runId: id, status: run.status, base: run.base_ref ?? run.base_sha, layers };
       },
       /** Let the merge queue drain (tests). */
       settle: () => integrator.idle(),
       stop: async () => {
         clearInterval(timer);
         await daemon?.stop();
         await integrator.idle();
   ```

   with:

   ```js
         return { runId: id, status: run.status, base: run.base_ref ?? run.base_sha, layers };
       },
       invite,
       nodes: () => scheduler.listNodes(),
       /** @param {string} idOrName */
       revoke: (idOrName) => {
         const r = scheduler.revokeNode(idOrName);
         if (!r.revoked.length)
           throw Object.assign(new Error(`no remote node ${idOrName} to revoke`), { status: 404 });
         onChange();
         return r;
       },
       /** Where remote nodes connect, or null before the first invite. */
       remote: () =>
         remote ? { host: remote.host, port: remote.port, fingerprint: remote.fingerprint } : null,
       /** Let the merge queue drain (tests). */
       settle: () => integrator.idle(),
       stop: async () => {
         clearInterval(timer);
         await remote?.close();
         await daemon?.stop();
         await integrator.idle();
   ```

Edit `swarm/broker/http.js`:

1. Replace:

   ```js
       [
         'POST',
         /^\/api\/shutdown$/,
         () => {
   ```

   with:

   ```js
       [
         'POST',
         /^\/api\/invite$/,
         (_m, body) =>
           broker.invite({
             host: body.host ?? null,
             port: body.port ?? null,
             ttlMs: body.ttlMs,
             uses: body.uses,
           }),
       ],
       ['GET', /^\/api\/nodes$/, () => ({ nodes: broker.nodes(), remote: broker.remote() })],
       ['POST', /^\/api\/nodes\/([\w.-]+)\/revoke$/, (m) => broker.revoke(m[1])],
       [
         'POST',
         /^\/api\/shutdown$/,
         () => {
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/broker-remote.test.mjs tests/swarm/broker.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/broker/broker.js swarm/broker/http.js tests/swarm/broker-remote.test.mjs
git commit -m "feat(swarm): invite remote nodes, list them and revoke them from the broker"
```

---

### Task 9: Node list, status names, doctor

**Files:**
- Modify: `swarm/render.js`
- Modify: `swarm/doctor.js`
- Test: `tests/swarm/doctor-remote.test.mjs`

**Interfaces:**
- Consumes: Task 7 (`readEnrollments`, `certFileFor`), Task 5 (`createRemoteClient`), Task 2 (`hasOpenssl`), Task 1 (`PROTOCOL`, `upgradeCommand`).
- Produces, used by Task 10:
  - `renderNodes({ nodes, remote }, { now }) → string`: where the broker listens (or that it does not), one line per node (`<name> — <STATUS> — <leased>/<max> job(s)[ superswarm <v>][, seen <ago> ago]`, the local node as `local`), and how to revoke.
  - `renderStatus` shows a remote node's name instead of its id in the running list, and ends with `nodes: <name> <status>, …` when remote nodes that are not revoked exist.
  - `enrollmentChecks(home) → { name, ok, detail }[]`: per broker this machine joined, `node <name>` is ok when `hello` answers through the pinned certificate with this protocol; otherwise the detail carries the error or the upgrade command.
  - `runDoctor` adds an `openssl` line in a repository (a failure only once remote nodes are in use) and the enrollment lines on any machine.

- [ ] **Step 1: Write the failing test**

Create `tests/swarm/doctor-remote.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrollmentChecks } from '../../swarm/doctor.js';
import { renderNodes, renderStatus } from '../../swarm/render.js';
import { joinBroker } from '../../swarm/remote/node.js';
import { remoteBroker } from './helpers/remote-broker.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

test('doctor checks each broker this machine joined', async (t) => {
  const b = await remoteBroker(t);
  const home = tmpDir('swarm-node-home');
  await joinBroker({ token: b.invite(), home, name: 'n1', maxAgentJobs: 1, maxVerify: 1 });
  assert.deepEqual(await enrollmentChecks(home), [
    { name: 'node n1', ok: true, detail: `${b.url}: broker superswarm 9.9.9` },
  ]);
  await b.closeRemote();
  const [down] = await enrollmentChecks(home);
  assert.equal(down.ok, false);
  assert.match(down.detail, /cannot reach/);
  assert.deepEqual(await enrollmentChecks(tmpDir('swarm-empty-home')), []);
});

const NODES = [
  {
    id: 'local',
    name: 'host',
    is_local: 1,
    status: 'ONLINE',
    max_agent_jobs: 4,
    leased: 1,
    versions: {},
    last_seen_at: 0,
  },
  {
    id: 'node_1',
    name: 'gpu-box',
    is_local: 0,
    status: 'ONLINE',
    max_agent_jobs: 2,
    leased: 2,
    versions: { superswarm: '2026.12.3' },
    last_seen_at: 95_000,
  },
  {
    id: 'node_2',
    name: 'old',
    is_local: 0,
    status: 'REVOKED',
    max_agent_jobs: 1,
    leased: 0,
    versions: {},
    last_seen_at: 0,
  },
];

test('renderNodes lists every node and how to revoke one', () => {
  const text = renderNodes(
    { nodes: NODES, remote: { host: '10.0.0.5', port: 7420, fingerprint: 'AA' } },
    { now: 100_000 },
  );
  assert.equal(
    text,
    [
      'listening for remote nodes on https://10.0.0.5:7420',
      '  local — ONLINE — 1/4 job(s)',
      '  gpu-box — ONLINE — 2/2 job(s) superswarm 2026.12.3, seen 5s ago',
      '  old — REVOKED — 0/1 job(s), seen 2m ago',
      'revoke one with: superswarm nodes revoke <name>',
    ].join('\n'),
  );
  assert.match(
    renderNodes({ nodes: [NODES[0]], remote: null }),
    /^not listening for remote nodes: superswarm invite starts that\n {2}local/,
  );
});

test('status names the node a job runs on, and lists the remote nodes', () => {
  const run = {
    id: 'r1',
    status: 'EXECUTING',
    plan_path: 'p.md',
    reason: null,
    budget: {},
    spent_micros: 0,
    spent_tokens: 0,
    run_branch: 'swarm/r1',
    tasks: [{ id: 't1', n: 1, title: 'One', status: 'IMPLEMENTING', epic: 'main', fix_round: 0 }],
    epics: [{ id: 'e1', slug: 'main', status: 'EXECUTING', merged: 0, total: 1 }],
    leased: [
      { id: 'j1', kind: 'IMPLEMENT', lease_node: 'node_1', n: 1, epic: 'main', updated_at: 0 },
    ],
    rulings: [],
    events: [],
  };
  const text = renderStatus({ runs: [run], nodes: NODES, activeJobs: 0 }, { now: 1000 });
  assert.match(text, /IMPLEMENT task 1 on gpu-box \(1s\)/);
  assert.match(text, /\nnodes: gpu-box online$/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/doctor-remote.test.mjs`
Expected: FAIL. `swarm/doctor.js` has no export `enrollmentChecks`.

- [ ] **Step 3: Implement**

Edit `swarm/render.js`:

1. Replace:

   ```js
     if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
     const runs = all ? status.runs : status.runs.slice(0, 1);
     const lines = [];
     for (const run of runs) {
   ```

   with:

   ```js
     if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
     const runs = all ? status.runs : status.runs.slice(0, 1);
     /** @param {string} id */
     const nodeName = (id) => {
       const node = (status.nodes ?? []).find((/** @type {any} */ n) => n.id === id);
       return !node || node.is_local ? id : node.name;
     };
     const lines = [];
     for (const run of runs) {
   ```

2. Replace:

   ```js
             .join(' ');
           lines.push(
             `    ${j.kind}${where ? ` ${where}` : ''} on ${j.lease_node} (${ago(now - j.updated_at)})`,
           );
         }
   ```

   with:

   ```js
             .join(' ');
           lines.push(
             `    ${j.kind}${where ? ` ${where}` : ''} on ${nodeName(j.lease_node)} (${ago(now - j.updated_at)})`,
           );
         }
   ```

3. Replace:

   ```js
       }
     }
     return lines.join('\n');
   };
   ```

   with:

   ```js
       }
     }
     const remote = (status.nodes ?? []).filter(
       (/** @type {any} */ n) => !n.is_local && n.status !== 'REVOKED',
     );
     if (remote.length) {
       lines.push(
         `nodes: ${remote.map((/** @type {any} */ n) => `${n.name} ${n.status.toLowerCase()}`).join(', ')}`,
       );
     }
     return lines.join('\n');
   };

   /**
    * The broker's nodes, for `superswarm nodes`.
    * @param {{ nodes: any[], remote: { host: string, port: number, fingerprint: string } | null }} o
    * @param {{ now?: number }} [opts]
    */
   export const renderNodes = ({ nodes, remote }, { now = Date.now() } = {}) => {
     const lines = [
       remote
         ? `listening for remote nodes on https://${remote.host}:${remote.port}`
         : 'not listening for remote nodes: superswarm invite starts that',
     ];
     for (const n of nodes) {
       const version = n.versions?.superswarm ? ` superswarm ${n.versions.superswarm}` : '';
       const seen = n.is_local ? '' : `, seen ${ago(now - n.last_seen_at)} ago`;
       lines.push(
         `  ${n.is_local ? 'local' : n.name} — ${n.status} — ${n.leased}/${n.max_agent_jobs} job(s)${version}${seen}`,
       );
     }
     if (nodes.some((n) => !n.is_local && n.status !== 'REVOKED'))
       lines.push('revoke one with: superswarm nodes revoke <name>');
     return lines.join('\n');
   };
   ```

Replace the whole of `swarm/doctor.js` with:

```js
// @ts-check
/** `superswarm doctor`: check what a swarm run needs, one line per check. */
import { execFileSync } from 'node:child_process';
import { createOpenCodeRunner } from './node/runner-opencode.js';
import fs from 'node:fs';
import path from 'node:path';
import { runningBroker } from './broker/process.js';
import { hasOpenssl } from './remote/tls.js';
import { readEnrollments, certFileFor } from './remote/node.js';
import { createRemoteClient } from './remote/client.js';
import { PROTOCOL, upgradeCommand } from './remote/protocol.js';
import { homeDir } from './paths.js';

const ROSTER = ['implementer', 'implementer-deep', 'task-reviewer', 're-reviewer', 'code-reviewer'];

/** @param {string} v @returns {number[]} */
const parts = (v) => v.replace(/^v/, '').split('.').map(Number);
/** @param {number[]} a @param {number[]} b */
const atLeast = (a, b) => {
  for (let i = 0; i < b.length; i += 1) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
};

/**
 * One line per broker this machine joined as a remote node: reachable,
 * same certificate, same protocol (or the command that upgrades).
 * @param {string} home
 */
export const enrollmentChecks = async (home) => {
  const checks = [];
  for (const e of readEnrollments(home)) {
    const name = `node ${e.name}`;
    try {
      const cert = fs.readFileSync(certFileFor(home, e), 'utf8');
      const hello = await createRemoteClient({
        url: e.url,
        cert,
        fingerprint: e.fingerprint,
      }).hello();
      checks.push(
        hello.protocol === PROTOCOL
          ? { name, ok: true, detail: `${e.url}: broker superswarm ${hello.version}` }
          : {
              name,
              ok: false,
              detail: `${e.url} runs superswarm ${hello.version} (protocol ${hello.protocol}); upgrade this node: ${upgradeCommand(hello.version)}`,
            },
      );
    } catch (error) {
      checks.push({ name, ok: false, detail: `${e.url}: ${/** @type {Error} */ (error).message}` });
    }
  }
  return checks;
};

/**
 * @param {{ repoRoot: string | null, settings: any }} o
 * @returns {Promise<{ name: string, ok: boolean, detail: string }[]>}
 */
export const runDoctor = async ({ repoRoot, settings }) => {
  const checks = [];
  /** @param {string} name @param {boolean} ok @param {string} detail */
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  add(
    'node',
    atLeast(parts(process.version), [22, 13]),
    `${process.version} (needs 22.13 or later)`,
  );
  try {
    const v = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
    add('git', atLeast(parts(v.split(' ')[2] ?? '0'), [2, 38]), `${v} (needs 2.38 or later)`);
  } catch {
    add('git', false, 'git is not on PATH');
  }
  add('repository', Boolean(repoRoot), repoRoot ?? 'not inside a git repository');
  const swarm = settings.swarm;
  add(
    'swarm.enabled',
    swarm.enabled,
    swarm.enabled ? 'on' : 'off (superagent.json, or the solo preset)',
  );
  add(
    'swarm.verify',
    true,
    swarm.verify ? `"${swarm.verify}"` : 'not set: only per-task **Verify:** lines run',
  );

  if (swarm.runner !== 'opencode') {
    add('runner', true, `test runner module ${swarm.runner}`);
  } else if (!swarm.opencode.url) {
    add(
      'opencode',
      false,
      'swarm.opencode.url is not set: run `opencode serve` and set it (docs/swarm.md)',
    );
  } else {
    try {
      const runner = createOpenCodeRunner({
        url: swarm.opencode.url,
        headers: swarm.opencode.headers,
      });
      const agents = await runner.listAgents(repoRoot ?? process.cwd());
      const prefix = settings.agents?.prefix ?? '';
      const missing = ROSTER.map((a) => `${prefix}${a}`).filter((a) => !agents.includes(a));
      add(
        'opencode',
        missing.length === 0,
        missing.length
          ? `reachable, but missing agents: ${missing.join(', ')}`
          : `${swarm.opencode.url}: roster present`,
      );
    } catch (error) {
      add('opencode', false, `${swarm.opencode.url}: ${/** @type {Error} */ (error).message}`);
    }
  }
  if (repoRoot) {
    const remote = fs.existsSync(path.join(repoRoot, '.swarm', 'remote.json'));
    const openssl = hasOpenssl();
    add(
      'openssl',
      openssl || !remote,
      openssl
        ? 'present (makes the certificate remote nodes pin)'
        : 'not on PATH: `superswarm invite` needs it to make the broker certificate',
    );
  }
  checks.push(...(await enrollmentChecks(homeDir(swarm))));
  if (repoRoot) {
    const info = await runningBroker(repoRoot);
    add(
      'broker',
      true,
      info ? `running (pid ${info.pid}, port ${info.port})` : 'not running; starts on demand',
    );
  }
  return checks;
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/doctor-remote.test.mjs tests/swarm/broker.test.mjs tests/swarm/cli.test.mjs`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/render.js swarm/doctor.js tests/swarm/doctor-remote.test.mjs
git commit -m "feat(swarm): show nodes, name them in status, and check enrollments in doctor"
```

---

### Task 10: CLI: invite, nodes, join, node

**Files:**
- Modify: `swarm/cli-main.js`
- Modify: `tests/swarm/cli.test.mjs`

**Interfaces:**
- Consumes: Tasks 7, 8 and 9.
- Produces, used by Tasks 11 and 12:
  - `superswarm invite [--host H] [--port P] [--ttl 24h] [--uses 1] [--json]`: calls `/api/invite` and prints the address, how many nodes may join until when, and the `join` command (or the whole answer with `--json`).
  - `superswarm nodes [--json]` and `superswarm nodes revoke <name>`.
  - `superswarm join [url] --token T [--name N] [--max-jobs N] [--opencode-url U] [--runner M] [--replace] [--yes]`, outside any repository: reads the token (and checks `url`, if given, matches it), checks git and that OpenCode answers at the URL (`--opencode-url`, else `swarm.opencode.url`, else `http://127.0.0.1:4096`; skipped for a `--runner` module), prints the broker, the machine profile and what the node will offer, asks `Join? [y/N]` unless `--yes` (and refuses to ask without a terminal), joins, then works in the foreground. `--replace` takes the place of a node already joined under the name (after the broker's certificate changed).
  - `superswarm node [--broker URL]`: works for the broker this machine joined (`--broker` picks one when there are several).
  - A working node stops on SIGINT or SIGTERM, prints why it stopped, and exits 0 when stopped and 1 when the broker shut it out. Repeated identical log lines are printed once. The keep-alive timer and signal handlers are removed however the node ends, including when it fails to start (a missing saved certificate, say), so the command exits instead of hanging.
  - `duration(value) → ms`, exported: `90s`, `30m`, `24h`, `7d`, a bare number as hours.
  - New value flags `host`, `port`, `ttl`, `uses`, `token`, `name`, `max-jobs`, `opencode-url`, `runner`, `broker`; new boolean flags `yes` and `replace`.

- [ ] **Step 1: Write the failing test**

Edit `tests/swarm/cli.test.mjs`:

1. Replace:

   ```js
     assert.equal(status.runs[0].budget.usd, 0.5);
   });
   ```

   with:

   ```js
     assert.equal(status.runs[0].budget.usd, 0.5);
   });

   test('invite and join flags are checked before anything runs', async (t) => {
     const { duration } = await import('../../swarm/cli-main.js');
     assert.equal(duration('90s'), 90_000);
     assert.equal(duration('30m'), 1_800_000);
     assert.equal(duration('24h'), 86_400_000);
     assert.equal(duration('2'), 7_200_000);
     assert.equal(duration('7d'), 604_800_000);
     assert.throws(() => duration('soon'), /--ttl needs a duration/);
     assert.throws(() => duration('0h'), /--ttl needs a duration/);
     const { cli } = await cliRepo({ plan: PLAN });
     t.after(() => cli(['stop']));
     const uses = await cli(['invite', '--uses', '0']);
     assert.equal(uses.code, 1);
     assert.match(uses.stderr, /--uses needs a whole number of at least 1/);
     const noToken = await cli(['join', 'https://127.0.0.1:1']);
     assert.equal(noToken.code, 1);
     assert.match(noToken.stderr, /usage: superswarm join/);
     const badToken = await cli(['join', '--token', 'abc']);
     assert.match(badToken.stderr, /not a superswarm join token/);
     const none = await cli(['node']);
     assert.match(none.stderr, /has not joined a broker/);
     const revoke = await cli(['nodes', 'revoke', 'ghost']);
     assert.equal(revoke.code, 1);
     assert.match(revoke.stderr, /no remote node ghost to revoke/);
   });

   test('a node whose saved certificate is missing reports it and exits', async () => {
     const { cli, env } = await cliRepo({ plan: PLAN });
     const dir = path.join(env.SUPERSWARM_HOME, 'enrollments');
     fs.mkdirSync(dir, { recursive: true });
     fs.writeFileSync(
       path.join(dir, 'gone.json'),
       JSON.stringify({
         url: 'https://127.0.0.1:1',
         fingerprint: 'AA',
         nodeId: 'node_000000000000',
         credential: 'x',
         name: 'n',
         maxAgentJobs: 1,
         maxVerify: 1,
         runner: 'opencode',
         opencode: { url: 'http://127.0.0.1:1', headers: {} },
         joinedAt: 0,
       }),
     );
     const started = Date.now();
     const r = await cli(['node']);
     assert.equal(r.code, 1);
     assert.ok(Date.now() - started < 20_000, 'did not hang');
   });
   ```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/cli.test.mjs`
Expected: FAIL. `duration` is not a function.

- [ ] **Step 3: Implement**

Replace the whole of `swarm/cli-main.js` with:

```js
// @ts-check
/**
 * The superswarm commands. `swarm/cli.js` is the executable; it loads this
 * module after hiding node:sqlite's experimental-feature warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../.opencode/lib/config-schema.js';
import { resolveConfigDir } from '../.opencode/lib/paths.js';
import { createBroker } from './broker/broker.js';
import { startHttp } from './broker/http.js';
import {
  acquireLock,
  ensureBroker,
  runningBroker,
  callBroker,
  writeBrokerInfo,
  brokerInfoPath,
} from './broker/process.js';
import { createRunner as createOpenCodeRunner } from './node/runner-opencode.js';
import { renderStatus, renderRulings, renderStack, renderNodes } from './render.js';
import { runDoctor } from './doctor.js';
import { packageVersion, homeDir } from './paths.js';
import { createOpenCodeRunner as openCodeRunnerAt } from './node/runner-opencode.js';
import { profileMachine, joinBroker, readEnrollments, runRemoteNode } from './remote/node.js';
import { readToken } from './remote/tokens.js';

const CLI_PATH = fileURLToPath(new URL('./cli.js', import.meta.url));
const USAGE = `  superswarm start <plan.md> [--budget-usd N] [--budget-tokens N]
                                start a run (starts the broker if needed)
  superswarm status [--json] [--all]
  superswarm wait [run] [--timeout <s>]
  superswarm pause|cancel|sync [run]   (run defaults to the latest)
  superswarm resume [run] [--budget-usd +N] [--budget-tokens +N]
  superswarm rulings [run]      what the lead and the architect decided
  superswarm stack [run]        one branch per integrated epic, for stacked PRs
  superswarm retry <task-or-epic-id>
  superswarm stop               stop this repository's broker
  superswarm invite [--host H] [--port P] [--ttl 24h] [--uses 1] [--json]
                                a join token for a remote node, and the command to run there
  superswarm nodes [revoke <name>]
                                list the broker's nodes, or revoke a remote one
  superswarm join [url] --token T [--name N] [--max-jobs N] [--opencode-url U] [--replace] [--yes]
                                on a remote machine: join a broker, then work for it
  superswarm node [--broker url]
                                on a remote machine: work for the broker it joined
  superswarm doctor             check what a run needs
  superswarm broker [--repo D]  run the broker in the foreground (internal)`;

const VALUE_FLAGS = [
  'repo',
  'timeout',
  'budget-usd',
  'budget-tokens',
  'host',
  'port',
  'ttl',
  'uses',
  'token',
  'name',
  'max-jobs',
  'opencode-url',
  'runner',
  'broker',
];
const BOOLEAN_FLAGS = ['json', 'all', 'help', 'yes', 'replace'];

/** @param {string[]} argv */
const parseArgs = (argv) => {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  /** @type {string[]} */
  const unknown = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [key, inline] = a.slice(2).split(/=(.*)/s);
      const next = argv[i + 1];
      if (!VALUE_FLAGS.includes(key) && !BOOLEAN_FLAGS.includes(key)) unknown.push(a);
      else if (VALUE_FLAGS.includes(key) && inline !== undefined) flags[key] = inline;
      else if (VALUE_FLAGS.includes(key) && next !== undefined) {
        flags[key] = next;
        i += 1;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags, unknown };
};

/**
 * A non-negative number from a flag, `+N` allowed; undefined when absent.
 * @param {string | boolean | undefined} value @param {string} name
 */
const amount = (value, name) => {
  if (value === undefined) return undefined;
  const n = Number(String(value).trim().replace(/^\+/, ''));
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(n) || n < 0) {
    throw new Error(`--${name} needs a number, e.g. --${name} 20`);
  }
  return n;
};

/**
 * A whole number of at least `min` from a flag; undefined when absent.
 * @param {string | boolean | undefined} value @param {string} name @param {number} [min]
 */
const whole = (value, name, min = 1) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (typeof value !== 'string' || !Number.isInteger(n) || n < min)
    throw new Error(`--${name} needs a whole number of at least ${min}`);
  return n;
};

/** `90s`, `30m`, `24h`, `7d` (a bare number is hours) in milliseconds. @param {string | boolean | undefined} value */
export const duration = (value) => {
  if (value === undefined) return undefined;
  const m = String(value)
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*([smhd]?)$/);
  if (typeof value !== 'string' || !m || Number(m[1]) <= 0)
    throw new Error('--ttl needs a duration such as 30m, 24h or 7d');
  const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] || 'h'] ?? 3_600_000;
  return Math.round(Number(m[1]) * unit);
};

/** A log that drops a line repeating the one before it. */
const makeLog = () => {
  let last = '';
  return (/** @type {string} */ msg) => {
    if (msg === last) return;
    last = msg;
    console.log(`${new Date().toISOString()} ${msg}`);
  };
};

/** @param {string} question */
const confirm = async (question) => {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
};

/**
 * Work for a broker this machine joined, until stopped (or revoked).
 * @param {import('./remote/node.js').Enrollment} enrollment @param {string} home
 */
const runNodeForeground = async (enrollment, home) => {
  const log = makeLog();
  const runnerFactory =
    enrollment.runner === 'opencode'
      ? createOpenCodeRunner
      : (await import(pathToFileURL(enrollment.runner).href)).createRunner;
  // The daemon's timers do not hold the process open; this does, until the node stops.
  const keepAlive = setInterval(() => {}, 1 << 30);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    const node = await runRemoteNode({
      enrollment,
      home,
      runnerFactory,
      log,
      signal: controller.signal,
    });
    const reason = await node.done;
    log(`node ${enrollment.name} stopped: ${reason}`);
    return reason === 'stopped' ? 0 : 1;
  } finally {
    // Also when the node fails to start, so the error ends the process.
    clearInterval(keepAlive);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
};

/**
 * `superswarm join`: check this machine, ask, trade the token for a node
 * credential, then work. Never installs anything.
 * @param {string | undefined} urlArg @param {Record<string, string | boolean>} flags
 */
const joinCommand = async (urlArg, flags) => {
  if (typeof flags.token !== 'string')
    throw new Error('usage: superswarm join [url] --token <token>');
  const payload = readToken(flags.token);
  if (urlArg && urlArg.replace(/\/+$/, '') !== payload.url.replace(/\/+$/, ''))
    throw new Error(`the token is for ${payload.url}, not ${urlArg}`);
  const home = homeDir({});
  const profile = profileMachine();
  const settings = settingsFor(process.cwd());
  const runner =
    typeof flags.runner === 'string' ? path.resolve(process.cwd(), flags.runner) : 'opencode';
  const opencode = {
    url:
      (typeof flags['opencode-url'] === 'string' ? flags['opencode-url'] : null) ??
      settings.swarm.opencode.url ??
      'http://127.0.0.1:4096',
    headers: settings.swarm.opencode.headers ?? {},
  };
  const name =
    typeof flags.name === 'string'
      ? flags.name
      : profile.hostname.replace(/[^\w.-]+/g, '-').slice(0, 64) || 'node';
  const maxAgentJobs = whole(flags['max-jobs'], 'max-jobs') ?? profile.suggestedJobs;

  const problems = [];
  const gitCheck = (await runDoctor({ repoRoot: null, settings })).find((c) => c.name === 'git');
  if (gitCheck && !gitCheck.ok) problems.push(`git: ${gitCheck.detail}`);
  if (runner === 'opencode') {
    try {
      await openCodeRunnerAt({ url: opencode.url, headers: opencode.headers }).listAgents(home);
    } catch (error) {
      problems.push(
        `OpenCode is not answering at ${opencode.url} (${/** @type {Error} */ (error).message}). ` +
          'Install OpenCode, start `opencode serve --port 4096`, or pass --opencode-url. superswarm does not install it for you.',
      );
    }
  }
  if (problems.length) throw new Error(`this machine is not ready:\n  ${problems.join('\n  ')}`);

  console.log(`broker:  ${payload.url}`);
  console.log(
    `machine: ${profile.hostname}, ${profile.platform}, ${profile.cpus} CPUs, ${profile.memoryGb} GB`,
  );
  console.log(
    `node:    ${name}, ${maxAgentJobs} agent job(s) at once, ${profile.suggestedVerify} check(s) at once`,
  );
  console.log(`agents:  ${runner === 'opencode' ? `OpenCode at ${opencode.url}` : runner}`);
  console.log(
    'Jobs from this broker run commands on this machine as you, in worktrees under ' + home + '.',
  );
  if (!flags.yes) {
    if (!process.stdin.isTTY) throw new Error('add --yes to join without being asked');
    if (!(await confirm('Join? [y/N] '))) {
      console.log('not joined');
      return 1;
    }
  }
  const { enrollment, file } = await joinBroker({
    token: flags.token,
    home,
    name,
    maxAgentJobs,
    maxVerify: profile.suggestedVerify,
    runner,
    opencode,
    replace: flags.replace === true,
  });
  console.log(`joined as ${name}; credentials saved in ${file}`);
  console.log('Working now. Stop with Ctrl-C; start again later with: superswarm node');
  return runNodeForeground(enrollment, home);
};

/** @param {string} dir */
const repoRootFrom = (dir) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

/** @param {string} repoRoot */
const settingsFor = (repoRoot) =>
  loadConfig({ configDir: resolveConfigDir(), projectDir: repoRoot });

/** @param {any} swarm @param {string} repoRoot */
const loadRunnerFactory = async (swarm, repoRoot) => {
  if (swarm.runner === 'opencode') return createOpenCodeRunner;
  const mod = await import(pathToFileURL(path.resolve(repoRoot, swarm.runner)).href);
  if (typeof mod.createRunner !== 'function')
    throw new Error(`${swarm.runner} does not export createRunner`);
  return mod.createRunner;
};

/** The broker, in this process, until it is told to stop or goes idle. @param {string} repoRoot */
const runBrokerForeground = async (repoRoot) => {
  const release = acquireLock(repoRoot);
  const log = (/** @type {string} */ msg) => console.log(`${new Date().toISOString()} ${msg}`);
  const settings = settingsFor(repoRoot);
  const runnerFactory = await loadRunnerFactory(settings.swarm, repoRoot);
  /** @type {() => Promise<void>} */
  let shutdown = async () => {};
  const broker = await createBroker({
    repoRoot,
    settings,
    runnerFactory,
    log,
    onIdle: () => void shutdown(),
  });
  const token = crypto.randomBytes(24).toString('hex');
  const version = packageVersion();
  const { server, port } = await startHttp({
    broker,
    token,
    onShutdown: () => void shutdown(),
    version,
  });
  writeBrokerInfo(repoRoot, { pid: process.pid, port, token, version, startedAt: Date.now() });
  log(`broker ${version} listening on 127.0.0.1:${port} for ${repoRoot}`);
  let stopping = false;
  shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('broker stopping');
    server.close();
    await broker.stop();
    fs.rmSync(brokerInfoPath(repoRoot), { force: true });
    release();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
};

/** @param {string[]} argv */
export const main = async (argv) => {
  const { positional, flags, unknown } = parseArgs(argv);
  if (unknown.length) {
    console.error(`unknown flag ${unknown.join(', ')}\nusage:\n${USAGE}`);
    return 2;
  }
  const [command, ...rest] = positional;
  const repoRoot = repoRootFrom(typeof flags.repo === 'string' ? flags.repo : process.cwd());

  if (!command || flags.help || command === 'help') {
    console.log(`usage:\n${USAGE}`);
    return command ? 0 : 2;
  }
  if (command === 'join') return joinCommand(rest[0], flags);
  if (command === 'node') {
    const home = homeDir({});
    const all = readEnrollments(home);
    const chosen =
      typeof flags.broker === 'string'
        ? all.filter((e) => e.url === flags.broker.replace(/\/+$/, ''))
        : all;
    if (!all.length)
      throw new Error(
        `this machine has not joined a broker (looked in ${home}); run superswarm join`,
      );
    if (chosen.length !== 1)
      throw new Error(`pick a broker with --broker: ${all.map((e) => e.url).join(', ')}`);
    return runNodeForeground(chosen[0], home);
  }
  if (command === 'doctor') {
    const settings = repoRoot ? settingsFor(repoRoot) : settingsFor(process.cwd());
    const checks = await runDoctor({ repoRoot, settings });
    for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
    return checks.every((c) => c.ok) ? 0 : 1;
  }
  if (!repoRoot) throw new Error('not inside a git repository');
  const settings = settingsFor(repoRoot);
  if (!settings.swarm.enabled && command !== 'stop') {
    throw new Error(
      'the swarm is disabled (swarm.enabled is false in superagent.json, or the solo preset is on)',
    );
  }

  const broker = () => ensureBroker(repoRoot, { cliPath: CLI_PATH });
  const run = rest[0] ?? 'latest';

  switch (command) {
    case 'broker':
      await runBrokerForeground(repoRoot);
      return null;
    case 'start': {
      if (!rest[0]) throw new Error('usage: superswarm start <plan.md>');
      const planPath = path.relative(repoRoot, path.resolve(process.cwd(), rest[0]));
      const budget = {
        usd: amount(flags['budget-usd'], 'budget-usd'),
        tokens: amount(flags['budget-tokens'], 'budget-tokens'),
      };
      const r = await callBroker(await broker(), 'POST', '/api/runs', { planPath, budget });
      for (const w of r.warnings) console.log(`warning: ${w}`);
      const shape =
        r.epics > 1 || r.contracts
          ? `${r.epics} epics, ${r.tasks} tasks planned so far${r.contracts ? `, ${r.contracts} contract(s)` : ''}`
          : `${r.tasks} tasks`;
      console.log(`started run ${r.runId}: ${shape}. The result lands on branch ${r.branch}.`);
      console.log('Follow it with: superswarm status');
      return 0;
    }
    case 'status': {
      const info = await runningBroker(repoRoot);
      if (!info && !fs.existsSync(path.join(repoRoot, '.swarm', 'swarm.db'))) {
        console.log(
          flags.json
            ? JSON.stringify({ runs: [], nodes: [], activeJobs: 0 })
            : 'No swarm runs yet.',
        );
        return 0;
      }
      const status = await callBroker(info ?? (await broker()), 'GET', '/api/status');
      console.log(
        flags.json
          ? JSON.stringify(status, null, 2)
          : renderStatus(status, { all: Boolean(flags.all) }),
      );
      return 0;
    }
    case 'wait': {
      const timeoutMs = Number(flags.timeout ?? 0) * 1000;
      const end = timeoutMs ? Date.now() + timeoutMs : Infinity;
      for (;;) {
        const status = await callBroker(await broker(), 'GET', '/api/status');
        const r =
          run === 'latest'
            ? status.runs[0]
            : status.runs.find((/** @type {any} */ x) => x.id === run);
        if (!r) throw new Error(`no run ${run}`);
        if (['DONE', 'FAILED', 'CANCELLED', 'PAUSED'].includes(r.status)) {
          console.log(renderStatus({ ...status, runs: [r] }));
          return r.status === 'DONE' ? 0 : 1;
        }
        if (Date.now() > end) {
          console.log(`still ${r.status} after ${flags.timeout}s`);
          return 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    case 'rulings': {
      const r = await callBroker(await broker(), 'GET', `/api/runs/${encodeURIComponent(run)}`);
      console.log(flags.json ? JSON.stringify(r.rulings, null, 2) : renderRulings(r));
      return 0;
    }
    case 'stack': {
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/runs/${encodeURIComponent(run)}/stack`,
      );
      console.log(flags.json ? JSON.stringify(r, null, 2) : renderStack(r));
      return 0;
    }
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'sync': {
      const body =
        command === 'resume'
          ? {
              addUsd: amount(flags['budget-usd'], 'budget-usd') ?? 0,
              addTokens: amount(flags['budget-tokens'], 'budget-tokens') ?? 0,
            }
          : undefined;
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/runs/${encodeURIComponent(run)}/${command}`,
        body,
      );
      console.log(
        command === 'sync'
          ? `branch ${r.branch} updated in your repository`
          : r.ok === 'raised'
            ? 'budget raised (the run was already running)'
            : r.ok
              ? `${command}d`
              : `nothing to ${command}`,
      );
      return 0;
    }
    case 'retry': {
      if (!rest[0]) throw new Error('usage: superswarm retry <task-or-epic-id>');
      const r = await callBroker(
        await broker(),
        'POST',
        `/api/retry/${encodeURIComponent(rest[0])}`,
      );
      console.log(
        r.kind === 'task'
          ? `task ${r.n} queued again from scratch`
          : r.replanned
            ? 'epic queued to be planned again'
            : 'epic queued for its final review again',
      );
      return 0;
    }
    case 'invite': {
      const r = await callBroker(await broker(), 'POST', '/api/invite', {
        host: typeof flags.host === 'string' ? flags.host : null,
        port: whole(flags.port, 'port', 0) ?? null,
        ttlMs: duration(flags.ttl ?? '24h'),
        uses: whole(flags.uses, 'uses') ?? 1,
      });
      if (flags.json) {
        console.log(JSON.stringify(r, null, 2));
        return 0;
      }
      console.log(
        `Listening for remote nodes on ${r.url} (certificate ${r.fingerprint.slice(0, 23)}…).`,
      );
      console.log(
        `This token lets ${r.uses} node(s) join until ${new Date(r.expiresAt).toISOString()}. On the remote machine run:\n`,
      );
      console.log(`  ${r.command}\n`);
      console.log(
        'Keep the broker running while nodes work: it stops after swarm.idleExitMinutes with no run.',
      );
      return 0;
    }
    case 'nodes': {
      if (rest[0] === 'revoke') {
        if (!rest[1]) throw new Error('usage: superswarm nodes revoke <name>');
        const r = await callBroker(
          await broker(),
          'POST',
          `/api/nodes/${encodeURIComponent(rest[1])}/revoke`,
        );
        console.log(
          `revoked ${r.revoked.join(', ')}${r.requeued ? `; ${r.requeued} job(s) it held went back to the queue` : ''}`,
        );
        return 0;
      }
      if (rest[0]) throw new Error('usage: superswarm nodes [revoke <name>]');
      const r = await callBroker(await broker(), 'GET', '/api/nodes');
      console.log(flags.json ? JSON.stringify(r, null, 2) : renderNodes(r));
      return 0;
    }
    case 'stop': {
      const info = await runningBroker(repoRoot);
      if (!info) {
        console.log('no broker is running for this repository');
        return 0;
      }
      await callBroker(info, 'POST', '/api/shutdown');
      console.log(`broker ${info.pid} is stopping; unfinished runs resume when it next starts`);
      return 0;
    }
    default:
      console.error(`unknown command: ${command}\nusage:\n${USAGE}`);
      return 2;
  }
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bash tests/swarm/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add swarm/cli-main.js tests/swarm/cli.test.mjs
git commit -m "feat(swarm): add the invite, nodes, join and node commands"
```

---

### Task 11: End-to-end: three nodes, a partition, a broker crash

**Files:**
- Test: `tests/swarm/e2e-remote.test.mjs`

**Interfaces:**
- Consumes: the CLI from Task 10, run as separate processes: one broker per test repository, and each remote node as `superswarm join … --runner <fake runner> --yes` with its own `SUPERSWARM_HOME`, talking to the broker over HTTPS on 127.0.0.1.
- Produces: the phase's exit checks, as tests:
  - **Spread:** an 8-task plan finishes with the local node (one slot) and two remote nodes, each remote node implementing at least one task; a third node cannot join on a two-use token; `nodes` lists both; `nodes revoke n2` stops that node's process.
  - **Partition:** a node is frozen (`SIGSTOP`) mid-task; its lease expires, the job is reaped and leased by a second node at epoch 2, and the run finishes. When the first node wakes, nothing it does lands: there is exactly one `DONE`, and no ref for epoch 1 exists.
  - **Broker crash:** the broker is killed with `SIGKILL` while a remote node runs a job; the next CLI command starts a new broker on the same address, the node reconnects, and the job finishes at epoch 1 without being reaped.
  - "A revoked node can't fetch" is Task 5's git test; "the stale push is rejected" is Task 5's stale-epoch push.

- [ ] **Step 1: Write the test**

Create `tests/swarm/e2e-remote.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openStore } from '../../swarm/store.js';
import { git } from '../../swarm/git.js';
import { jobRef } from '../../swarm/exchange.js';
import { cliRepo, CLI, FAKE_RUNNER } from './helpers/cli-env.mjs';
import { tmpDir } from './helpers/git-fixture.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A flat plan of `count` independent tasks. */
const planText = (count) => {
  const rows = Array.from(
    { length: count },
    (_, i) => `| ${i + 1} — Task ${i + 1} | implementer | — | — | — |`,
  );
  const tasks = Array.from(
    { length: count },
    (_, i) => `### Task ${i + 1}: Task ${i + 1}\n\n**Files:**\n- Create: \`src/t${i + 1}.js\`\n`,
  );
  return `# Remote Plan\n\n## Task Order & Dependencies\n\n| Task | Agent | Depends on | Parallel with | Shared-file note |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n---\n\n${tasks.join('\n')}`;
};

/** `superswarm join` as a separate process: a remote node with its own home. */
const startNode = (t, { token, name, env }) => {
  const home = tmpDir(`swarm-remote-${name}`);
  const child = spawn(
    process.execPath,
    [
      CLI,
      'join',
      '--token',
      token,
      '--name',
      name,
      '--max-jobs',
      '2',
      '--runner',
      FAKE_RUNNER,
      '--yes',
    ],
    {
      cwd: tmpDir('swarm-remote-cwd'),
      env: { ...env, SUPERSWARM_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(() => {
    child.kill('SIGCONT');
    child.kill('SIGKILL');
  });
  return { child, home, exited, output: () => output };
};

const until = async (what, check, timeoutMs = 60000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const turns = (logFile) =>
  fs.existsSync(logFile)
    ? fs
        .readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

const invite = async (cli, uses) => {
  const r = await cli([
    'invite',
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--uses',
    String(uses),
    '--ttl',
    '1h',
    '--json',
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
};

test('a run spreads over the local node and two remote nodes', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { cli, env } = await cliRepo({
    plan: planText(8),
    swarm: { maxAgentJobs: 1, verify: 'node -e "process.exit(0)"' },
    env: { FAKE_RUNNER_DELAY_MS: '300', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 2);
  assert.match(
    inv.command,
    /^npx github:taylorelley\/superswarm join https:\/\/127\.0\.0\.1:\d+ --token \S+$/,
  );
  const n1 = startNode(t, { token: inv.token, name: 'n1', env });
  const n2 = startNode(t, { token: inv.token, name: 'n2', env });
  await until('both nodes to connect', async () => {
    const r = await cli(['nodes', '--json']);
    const nodes = JSON.parse(r.stdout).nodes;
    return ['n1', 'n2'].every((n) => nodes.find((x) => x.name === n)?.status === 'ONLINE');
  });
  const third = startNode(t, { token: inv.token, name: 'n3', env });
  assert.equal(await third.exited, 1);
  assert.match(third.output(), /used up/);

  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + n1.output() + n2.output());

  const implementers = turns(logFile).filter(
    (x) => x.event === 'start' && x.agent.includes('implementer'),
  );
  const ranOn = (home) => implementers.filter((x) => x.directory.startsWith(home)).length;
  assert.ok(ranOn(n1.home) > 0, `n1 implemented a task: ${n1.output()}`);
  assert.ok(ranOn(n2.home) > 0, 'n2 implemented a task');
  assert.equal(implementers.length, 8);

  const listing = await cli(['nodes']);
  assert.match(listing.stdout, /listening for remote nodes on https:\/\/127\.0\.0\.1:\d+/);
  assert.match(listing.stdout, /n1 — ONLINE/);
  assert.match(listing.stdout, /n2 — ONLINE/);

  // Revoked: the node is shut out at its next request and stops.
  const revoke = await cli(['nodes', 'revoke', 'n2']);
  assert.equal(revoke.code, 0, revoke.stderr);
  assert.match(revoke.stdout, /revoked n2/);
  assert.equal(await n2.exited, 1);
  assert.match(n2.output(), /no longer accepts this node/);
});

test('a node cut off mid-job loses the job to another node, and its late result is refused', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { repo, cli, env } = await cliRepo({
    plan: planText(1),
    swarm: { maxAgentJobs: 0, leaseMs: 3000, heartbeatMs: 500 },
    env: { FAKE_RUNNER_DELAY_MS: '2500', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 2);
  const a = startNode(t, { token: inv.token, name: 'a', env });
  await until('node a to connect', async () =>
    JSON.parse((await cli(['nodes', '--json'])).stdout).nodes.some((x) => x.name === 'a'),
  );
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  await until('node a to start the task', () =>
    turns(logFile).some((x) => x.event === 'start' && x.directory.startsWith(a.home)),
  );
  a.child.kill('SIGSTOP'); // the network is gone: no heartbeats, no result
  const b = startNode(t, { token: inv.token, name: 'b', env });
  const wait = await cli(['wait', '--timeout', '120']);
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + b.output());
  a.child.kill('SIGCONT'); // back: its lease is long gone
  await sleep(4000);

  const store = openStore(path.join(repo, '.swarm', 'swarm.db'));
  try {
    const job = store.get("SELECT * FROM jobs WHERE kind = 'IMPLEMENT'");
    const ids = Object.fromEntries(
      store.all('SELECT id, name FROM nodes').map((n) => [n.name, n.id]),
    );
    const leases = store
      .all(
        "SELECT payload FROM events WHERE entity_id = ? AND type = 'LEASED' ORDER BY seq",
        job.id,
      )
      .map((e) => JSON.parse(e.payload));
    assert.deepEqual(
      leases.map((l) => [l.nodeId, l.epoch]),
      [
        [ids.a, 1],
        [ids.b, 2],
      ],
    );
    assert.equal(
      store.get(
        "SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'LEASE_EXPIRED'",
        job.id,
      ).c,
      1,
    );
    assert.equal(
      store.get("SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'DONE'", job.id).c,
      1,
    );
    assert.equal(job.lease_node, ids.b);
    const exchange = path.join(repo, '.swarm', 'exchange.git');
    const run = store.get('SELECT id FROM runs').id;
    const stale = await git(exchange, ['rev-parse', '-q', '--verify', jobRef(run, job.id, 1)], {
      allowFail: true,
    });
    assert.equal(stale.code, 1, 'nothing landed for the lost epoch');
  } finally {
    store.close();
  }
  assert.match(a.output(), /lost the lease|failed on this node|lease .* is gone|no longer held/);
});

test('a remote node keeps its job through a broker crash and restart', async (t) => {
  const logFile = path.join(tmpDir('swarm-remote-log'), 'turns.jsonl');
  const { repo, cli, env } = await cliRepo({
    plan: planText(1),
    swarm: { maxAgentJobs: 0, heartbeatMs: 500 },
    env: { FAKE_RUNNER_DELAY_MS: '4000', FAKE_RUNNER_LOG: logFile },
  });
  t.after(() => cli(['stop']));
  const inv = await invite(cli, 1);
  const a = startNode(t, { token: inv.token, name: 'a', env });
  await until('node a to connect', async () =>
    JSON.parse((await cli(['nodes', '--json'])).stdout).nodes.some((x) => x.name === 'a'),
  );
  assert.equal((await cli(['start', 'docs/plan.md'])).code, 0);
  await until('node a to start the task', () =>
    turns(logFile).some((x) => x.event === 'start' && x.directory.startsWith(a.home)),
  );
  const { pid } = JSON.parse(fs.readFileSync(path.join(repo, '.swarm', 'broker.json'), 'utf8'));
  process.kill(pid, 'SIGKILL');
  await sleep(500);
  const wait = await cli(['wait', '--timeout', '120']); // starts a new broker on the same port
  assert.equal(wait.code, 0, wait.stdout + wait.stderr + a.output());
  const store = openStore(path.join(repo, '.swarm', 'swarm.db'));
  try {
    const job = store.get("SELECT * FROM jobs WHERE kind = 'IMPLEMENT'");
    assert.equal(job.lease_epoch, 1, 'the job was not run again');
    assert.equal(
      store.get(
        "SELECT COUNT(*) AS c FROM events WHERE entity_id = ? AND type = 'LEASE_EXPIRED'",
        job.id,
      ).c,
      0,
    );
  } finally {
    store.close();
  }
  assert.ok(a.child.exitCode === null, 'the node is still running');
});
```

- [ ] **Step 2: Run it**

Run: `node --test tests/swarm/e2e-remote.test.mjs`
Expected: PASS (about 40 seconds). If the partition test fails, run it alone and read the node's output in the assertion message: the usual cause is the broker's reaper interval (`tickMs`, 5 s) against `leaseMs` 3 s.

- [ ] **Step 3: Run everything**

Run: `bash tests/swarm/run-tests.sh && bash tests/opencode/run-tests.sh && bash tests/claude-code/run-tests.sh`
Expected: PASS.

- [ ] **Step 4: Lint and commit**

```bash
npm run lint && npm run format:check
git add tests/swarm/e2e-remote.test.mjs
git commit -m "test(swarm): remote nodes end to end: spread, partition, broker crash"
```

---

### Task 12: `/swarm`, skill, docs and spec

**Files:**
- Modify: `.opencode/lib/swarm-command.js`
- Modify: `tests/swarm/opencode-command.test.mjs`
- Modify: `skills/swarm-execution/SKILL.md`
- Modify: `docs/swarm.md`
- Modify: `docs/specs/2026-12-09-superswarm-design.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: the commands and behaviour of Tasks 1–11.
- Produces:
  - `/swarm nodes …` runs `superswarm nodes …`. `/swarm invite` makes no token: it answers that a join token is a credential, which would land in the conversation, and that the human runs `superswarm invite` in a terminal.
  - The `swarm-execution` skill: never ask for, print or relay a join token; list nodes; revoke only on the human's request.
  - `docs/swarm.md`: status phase 3, `openssl` in the requirements, a **Remote nodes** section (invite, join, what a node gets, managing nodes, how it is secured, restarts), the new state files, three troubleshooting entries, and Task 13 in "Verified against".
  - The spec: §10's table matches what was built (listener, certificate, token format, credentials, git paths, protocol), §13 steps 3–4, §14's partition, version and revocation rows, and the phase 3 plan link in §15.
  - `README.md`: status phase 3.

- [ ] **Step 1: Write the failing test**

Edit `tests/swarm/opencode-command.test.mjs`:

1. Replace:

   ```js
     assert.match(refused, /not a swarm command/);
     assert.equal(calls.length, 2);
   });
   ```

   with:

   ```js
     assert.match(refused, /not a swarm command/);
     assert.equal(calls.length, 2);
     await swarmReport('nodes revoke box', { projectDir: '/p', run });
     assert.deepEqual(calls[2].args, ['nodes', 'revoke', 'box']);
     const invite = await swarmReport('invite --uses 2', { projectDir: '/p', run });
     assert.match(invite, /join token is a credential/);
     assert.match(invite, /`superswarm invite` in a terminal/);
     assert.equal(calls.length, 3, 'no token is made through /swarm');
   });
   ```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/swarm/opencode-command.test.mjs`
Expected: FAIL. `/swarm nodes` is refused as "not a swarm command".

- [ ] **Step 3: Implement**

Edit `.opencode/lib/swarm-command.js`:

1. Replace:

   ```js
    *   /swarm                 status of the latest run
    *   /swarm start <plan>    start a run
    *   /swarm pause|resume|cancel|sync|retry|rulings|stack|stop|doctor ...
    */
   import { execFile } from 'child_process';
   ```

   with:

   ```js
    *   /swarm                 status of the latest run
    *   /swarm start <plan>    start a run
    *   /swarm pause|resume|cancel|sync|retry|rulings|stack|stop|doctor|nodes ...
    *
    * Not `invite`: its join token is a credential, and this command's output
    * goes into the session. The human runs `superswarm invite` in a terminal.
    */
   import { execFile } from 'child_process';
   ```

2. Replace:

   ```js
     'stop',
     'doctor',
   ]);
   ```

   with:

   ```js
     'stop',
     'doctor',
     'nodes',
   ]);
   ```

3. Replace:

   ```js
       .filter(Boolean);
     const [command = 'status', ...rest] = words;
     if (!ALLOWED.has(command)) {
       return [
   ```

   with:

   ```js
       .filter(Boolean);
     const [command = 'status', ...rest] = words;
     if (command === 'invite') {
       return [
         'A join token is a credential, so `/swarm` does not make one: it would land in this conversation.',
         'Your human partner runs `superswarm invite` in a terminal in this project; see docs/swarm.md, "Remote nodes".',
         '',
         'Tell your human partner this and stop. Do not take any other action.',
       ].join('\n');
     }
     if (!ALLOWED.has(command)) {
       return [
   ```

Edit `skills/swarm-execution/SKILL.md`:

1. Replace:

   ```markdown
   run's rulings in the PR descriptions.

   Never edit `.swarm/`: it is the broker's state.
   ```

   with:

   ```markdown
   run's rulings in the PR descriptions.

   ## Remote nodes

   Other machines your human partner controls can take jobs as remote nodes
   (docs/swarm.md, "Remote nodes"). The join token is a credential: your human
   partner makes it with `superswarm invite` in a terminal. Never ask for a
   token, and never print or relay one. `scripts/swarm nodes` lists the nodes;
   `scripts/swarm nodes revoke <name>` shuts one out, and only on your human
   partner's request.

   Never edit `.swarm/`: it is the broker's state.
   ```

Edit `docs/swarm.md`:

1. Replace:

   ```markdown
   branch, `swarm/<run>`, in your repository.

   Status: **phase 2**. One machine (the built-in local node), OpenCode only. A
   flat plan runs as one epic; a **run plan** runs several epics against shared
   contracts, each planned by its lead, and finishes as one stacked branch per
   epic. Escalations go to the lead before a human, runs have budgets, and the
   sidebar panel has a Swarm section. Remote nodes are phase 3 (see the design
   spec, `docs/specs/2026-12-09-superswarm-design.md`). Claude Code is not
   supported.

   ## Requirements
   ```

   with:

   ```markdown
   branch, `swarm/<run>`, in your repository.

   Status: **phase 3**. A flat plan runs as one epic; a **run plan** runs
   several epics against shared contracts, each planned by its lead, and
   finishes as one stacked branch per epic. Escalations go to the lead before a
   human, runs have budgets, and the sidebar panel has a Swarm section. Besides
   the built-in local node, **remote nodes** (other machines you control) can
   join a broker and take jobs (see [Remote nodes](#remote-nodes)). OpenCode
   only; Claude Code is not supported. What comes next is in the design spec,
   `docs/specs/2026-12-09-superswarm-design.md`.

   ## Requirements
   ```

2. Replace:

   ```markdown
   - A running OpenCode server with superswarm installed as its plugin, so the
     superagent roster (`implementer`, `task-reviewer`, …) exists there.

   `superswarm doctor` (or `/swarm doctor` in OpenCode) checks all of these.
   ```

   with:

   ```markdown
   - A running OpenCode server with superswarm installed as its plugin, so the
     superagent roster (`implementer`, `task-reviewer`, …) exists there.
   - For remote nodes only: `openssl` on the broker's machine (it makes the
     broker's certificate once), and the same requirements on each node.

   `superswarm doctor` (or `/swarm doctor` in OpenCode) checks all of these.
   ```

3. Replace:

   ```markdown
   and the `retry` command for it.

   ## Where state lives
   ```

   with:

   ````markdown
   and the `retry` command for it.

   ## Remote nodes

   Other machines you control can work for a broker: each is a **remote node**
   that leases jobs over HTTPS, clones from the broker, and pushes each result
   back. The broker's machine keeps the blackboard, the merge queue and your
   repository; nothing else needs to be shared.

   **On the broker's machine**, in the repository:

   ```bash
   superswarm invite --host 100.64.0.12 --ttl 24h --uses 1
   ```

   The broker starts listening on that address (port 7420 unless `--port`;
   `--host` defaults to this machine's first non-loopback IPv4 address) and
   prints a one-line command with a **join token**. The token is a credential:
   send it to yourself, not to a chat. `/swarm` will not make one, for that
   reason. `--uses N` lets N machines join with the same token.

   **On the remote machine**, with Node 22.13+, git 2.38+ and an OpenCode
   server running (`opencode serve --port 4096`, with superswarm as its plugin):

   ```bash
   npx github:taylorelley/superswarm join https://100.64.0.12:7420 --token <token>
   ```

   `join` checks git and OpenCode (it never installs anything), shows what it
   found (CPUs, memory, the agent-job slots it will offer) and asks before
   joining. Flags: `--name` (default: the hostname), `--max-jobs N`,
   `--opencode-url URL` (default: `swarm.opencode.url` from this machine's
   `superagent.json`, else `http://127.0.0.1:4096`), `--yes` to skip the
   question. It then works in the foreground until Ctrl-C. Later,
   `superswarm node` starts it again with the saved credential. Keeping a node
   running across reboots (`--daemon`) is not built yet.

   **What a node gets.** The repository's swarm settings (`verify`, `setup`,
   `setupCache`, `protected`, …) come from the broker; the node's own
   `superagent.json` only supplies its OpenCode server. Jobs run commands on
   the node as the user who ran `join`, like the local node does (see
   [Headless permissions](#headless-permissions)).

   **Managing nodes**, on the broker's machine:

   ```bash
   superswarm nodes              # every node: status, running jobs, version
   superswarm nodes revoke <name>
   ```

   Revoking takes effect at the node's next request: it can no longer fetch,
   push or lease, its jobs go back to the queue, and the node process stops.

   **How it is secured.**

   - The broker serves nodes over TLS only, with a self-signed certificate.
     The join token carries the certificate's SHA-256 fingerprint and the node
     pins it: a node refuses a broker that presents any other certificate.
     If you invite on a new address, the broker makes a new certificate and
     nodes that joined before stop with a certificate mismatch. Make a new
     invite and, on each node, run `superswarm join --token <new> --replace`:
     the broker revokes the node's old entry (its jobs go back to the queue)
     and the node forgets the old enrollment. Without `--replace` the join is
     refused because the name is taken; `superswarm nodes revoke <name>` on
     the broker first works too.
   - A join token is signed by the broker and expires (`--ttl`); the broker
     counts its uses. Joining trades it for a random per-node credential, which
     the broker stores only as a hash.
   - Git runs through `git http-backend` against the broker's exchange repo
     only. Any enrolled node can fetch. A push goes to a URL naming one job and
     lease epoch; the broker refuses it unless that node holds that lease, and
     a hook refuses any ref but that job's upload ref (deletes included). A
     node never writes a job's result ref: the broker creates it when it
     accepts the result, in the same transaction that checks the lease, and
     never moves it. A node cut off long enough to lose its lease finds its
     late push and result refused, and the job has already been run
     elsewhere; a push that was already arriving when the lease was lost can
     change only its own upload ref, which nothing reads.
   - What a node reports is not trusted for merging: the merge queue, on the
     broker's machine, re-runs the scope check and the checks before anything
     lands.
   - The broker and its nodes check each other's protocol version. A node
     running an older or newer superswarm gets no jobs, and its error (and
     `superswarm doctor` on the node) prints the command that runs a matching
     version.

   **Restarts.** The broker keeps its address in `.swarm/remote.json` and
   listens there again when it next starts. Jobs a remote node holds get
   `swarm.restartGraceMs` (120 s) to report back before they are requeued, so a
   broker restart does not throw away their work. A node keeps retrying while
   the broker is down; remember the broker exits after `swarm.idleExitMinutes`
   with no run executing, and `superswarm status` starts it again.

   ## Where state lives
   ````

4. Replace:

   ```markdown
   | `.swarm/broker.json`, `broker.lock`, `broker.log` | The running broker's port and token (mode 0600), its pid, its log. |
   | `.swarm/panel.json` | A summary of the latest run, for the sidebar panel's Swarm section. |
   | `~/.superswarm/` (`swarm.home`, `$SUPERSWARM_HOME`) | The node's partial-clone cache, job worktrees and setup cache. |

   `.swarm/` ignores itself. Delete it to forget every run (stop the broker
   ```

   with:

   ```markdown
   | `.swarm/broker.json`, `broker.lock`, `broker.log` | The running broker's port and token (mode 0600), its pid, its log. |
   | `.swarm/panel.json` | A summary of the latest run, for the sidebar panel's Swarm section. |
   | `.swarm/secret`, `.swarm/tls/` | The key join tokens are signed with, and the broker's certificate and key (mode 0600). |
   | `.swarm/remote.json`, `.swarm/hooks/` | Where remote nodes connect; the hook that limits their pushes. |
   | `~/.superswarm/` (`swarm.home`, `$SUPERSWARM_HOME`) | The node's partial-clone cache, job worktrees and setup cache. On a remote node, also `enrollments/`: its credential and the broker's pinned certificate (mode 0600). |

   `.swarm/` ignores itself. Delete it to forget every run (stop the broker
   ```

5. Replace:

   ```markdown
   - **A task says `(the lead is ruling)`**: an `ADJUDICATE` job is queued or
     running; it is not waiting for you yet.

   ## Verified against

   Not yet checked against a real OpenCode server (phase 1 Task 18 and phase 2
   Task 13 hold the manual checks). The runner follows
   OpenCode's published OpenAPI document (`https://opencode.ai/docs/openapi.json`,
   read on 2026-12-09), and its tests run against a fake server built from
   ```

   with:

   ```markdown
   - **A task says `(the lead is ruling)`**: an `ADJUDICATE` job is queued or
     running; it is not waiting for you yet.
   - **`join` says the broker presented another certificate**: the broker made
     a new one (it was invited on a new address), or something is intercepting
     the connection. Ask for a new invite; do not work around it.
   - **A remote node cannot reach the broker**: check the address and port
     from another machine, and that no proxy sits in between (set `NO_PROXY`
     to the broker's address if `HTTPS_PROXY` is set on the node).
   - **A remote node says it must be upgraded**: run the command it prints on
     the node; the broker and node must speak the same protocol.

   ## Verified against

   Not yet checked against a real OpenCode server (phase 1 Task 18 and phase 2
   Task 13 hold the manual checks), nor with remote nodes on real separate
   machines (phase 3 Task 13). The runner follows
   OpenCode's published OpenAPI document (`https://opencode.ai/docs/openapi.json`,
   read on 2026-12-09), and its tests run against a fake server built from
   ```

Edit `docs/specs/2026-12-09-superswarm-design.md`:

1. Replace:

   ```markdown
   | `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated; the ref itself is created at the epic's first merge (for a flat plan, the single epic `main`'s branch exists from the start). Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
   | `swarm-stack/<run>/<NN>-<slug>` | `superswarm stack` | One per integrated epic, at the run-branch commit that merged it, in integration order: the stacked-PR layers. Copied into the user's repository. |
   | `refs/swarm/<run>/j/<job>/<epoch>` | the node holding that lease | A job's result. Write-once, one per epoch. |

   ### 8.3 Contract commit
   ```

   with:

   ```markdown
   | `swarm-epic/<run>/<slug>` | scheduler (merge queue) | Forks from `swarm/<run>` once the epic's dependencies are integrated; the ref itself is created at the epic's first merge (for a flat plan, the single epic `main`'s branch exists from the start). Not under `swarm/<run>/`: git can't hold a branch and a branch below it. |
   | `swarm-stack/<run>/<NN>-<slug>` | `superswarm stack` | One per integrated epic, at the run-branch commit that merged it, in integration order: the stacked-PR layers. Copied into the user's repository. |
   | `refs/swarm/<run>/j/<job>/<epoch>` | a local node holding that lease; for a remote node, the broker when it accepts the result | A job's result. Write-once, one per epoch. |
   | `refs/swarm/<run>/in/<job>/<epoch>` | the remote node holding that lease | A remote job's upload: scratch, read only when its result is accepted, then deleted. |

   ### 8.3 Contract commit
   ```

2. Replace:

   ```markdown
     reviews. Each is created detached at the job's start commit and removed
     when the job ends. The agent commits.
     The node pushes `HEAD:refs/swarm/<run>/j/<job>/<epoch>`.
   - `setup_cmd` from the run config runs once per worktree, with a dependency
     cache keyed by lockfile hash. A pool of pre-warmed worktrees is a later
   ```

   with:

   ```markdown
     reviews. Each is created detached at the job's start commit and removed
     when the job ends. The agent commits.
     The node pushes `HEAD:refs/swarm/<run>/j/<job>/<epoch>` (a remote node
     pushes to the job's upload ref, `refs/swarm/<run>/in/<job>/<epoch>`).
   - `setup_cmd` from the run config runs once per worktree, with a dependency
     cache keyed by lockfile hash. A pool of pre-warmed worktrees is a later
   ```

3. Replace:

   ```markdown
   | Control | Mechanism |
   |---|---|
   | Exposure | Loopback by default. `/swarm invite` binds a chosen interface (it suggests Tailscale or LAN) and says so. |
   | Transport | TLS on every non-loopback interface. A self-signed cert is generated once, and the join token carries its SHA-256 fingerprint, which the node pins. No plain-HTTP fallback. |
   | Join | HMAC-signed token (WebCrypto, no JWT library) containing broker URL, cert fingerprint, expiry and max uses. `/swarm invite --ttl 24h --uses 1`. |
   | Node identity | Joining trades the token for a random per-node credential, stored hashed. `/swarm nodes revoke <name>` revokes it. |
   | Git writes | `git http-backend` runs against the exchange repo only. The push URL encodes `(job, epoch)`, and the broker checks the lease before spawning the backend. It sets `REMOTE_USER` and `SWARM_ALLOWED_REF=refs/swarm/<run>/j/<job>/<epoch>`. The exchange repo's `pre-receive` hook rejects every other ref update, including deletes. |
   | Git reads | Any authenticated node can fetch. Nodes see the code. That's acceptable under the threat model and documented. |
   | Untrusted results | Node gate results are advisory. The merge queue re-runs scope and verify on a `trusted_integrator` node: the coordinator by default. |
   | Agent permissions | Workers run OpenCode in worker mode with superagent's roster permissions: no `subagent`, `edit` limited to the worktree. Containerized jobs are an option for later. |
   ```

   with:

   ```markdown
   | Control | Mechanism |
   |---|---|
   | Exposure | Loopback by default. `superswarm invite --host <addr>` starts a second, TLS-only listener for nodes on that address (default: the first non-loopback IPv4 address, port 7420) and says so. The admin API stays on loopback. |
   | Transport | TLS on the node listener, never plain HTTP. A self-signed cert (made once with `openssl`, naming every invited host) is kept in `.swarm/tls/`. The join token carries its SHA-256 fingerprint, which the node pins for every request and gives git as its only CA. Inviting on a new host makes a new cert, so earlier nodes must join again. |
   | Join | Token = base64url(JSON `{ v, id, url, fp, exp }`) + HMAC-SHA256 with `.swarm/secret` (`node:crypto`, no JWT library). Uses are counted by the broker in an `invites` table, not trusted from the token. `superswarm invite --ttl 24h --uses 1`. Not offered through `/swarm`: the token is a credential and the command's output enters the session. |
   | Node identity | Joining trades the token for a random per-node credential (`Authorization: Bearer <node>.<secret>`), stored as a SHA-256 hash. `superswarm nodes revoke <name>` clears it and requeues the node's leases. |
   | Git writes | `git http-backend` runs against the exchange repo only (`/git/exchange.git`, upload-pack only). A push goes to `/git/push/<job>/<epoch>/exchange.git` (receive-pack only); the broker checks the lease before spawning the backend, which it runs with `REMOTE_USER` and `SWARM_ALLOWED_REF=refs/swarm/<run>/in/<job>/<epoch>`, the job's upload ref. A `pre-receive` hook, set through `core.hooksPath` for these pushes only, rejects every other ref update, including deletes. A remote result must name the job's result ref, and its upload ref must hold the commit it reports; the broker then creates the result ref (create, never move) inside the transaction that checks the lease and records the result. A push still arriving when its lease is lost can change only its upload ref. |
   | Git reads | Any authenticated node can fetch. Nodes see the code. That's acceptable under the threat model and documented. A node keeps its credential in its partial-clone cache's config (mode 0600), so git run by an agent in a worktree can fetch missing objects. |
   | Protocol | Every node request carries `x-superswarm-protocol`. A mismatch gets `426` with the command that runs the broker's version; the node stops. |
   | Untrusted results | Node gate results are advisory. The merge queue re-runs scope and verify on a `trusted_integrator` node: the coordinator by default. |
   | Agent permissions | Workers run OpenCode in worker mode with superagent's roster permissions: no `subagent`, `edit` limited to the worktree. Containerized jobs are an option for later. |
   ```

4. Replace:

   ```markdown
      starts the broker if it isn't running (loopback, `.swarm/` created and
      git-ignored). The broker registers its built-in local node.
   3. **Add a machine:** `/swarm invite` asks which interface to bind, creates
      the TLS cert if needed, and prints:
      `npx github:taylorelley/superswarm join https://100.64.0.12:7420 --token …`
   4. **Join** runs preflight checks (`git ≥ 2.38`, `opencode` present and its
      version, the needed provider credentials for at least one slot), profiles
      the machine, prints the slots it can serve, and asks for confirmation.
      `--daemon` installs a systemd user unit or a launchd agent.
      `superswarm doctor` explains every failed check. Join never installs
      OpenCode silently: it prints the command to run.

   ---
   ```

   with:

   ```markdown
      starts the broker if it isn't running (loopback, `.swarm/` created and
      git-ignored). The broker registers its built-in local node.
   3. **Add a machine:** `superswarm invite [--host H] [--port P]`, in a
      terminal, binds the node listener, creates the TLS cert if needed, and
      prints:
      `npx github:taylorelley/superswarm join https://100.64.0.12:7420 --token …`
   4. **Join** runs preflight checks (`git ≥ 2.38`; the OpenCode server at
      `--opencode-url` answers), profiles the machine (CPUs, memory, suggested
      slots), prints what it found and asks for confirmation (`--yes` skips it).
      Then it works in the foreground; `superswarm node` restarts it later.
      The repository's job settings (`verify`, `setup`, …) come from the broker
      at register. `--daemon` (a systemd user unit or launchd agent) is phase 4.
      `superswarm doctor` on a node checks each broker it joined: reachable,
      same certificate, same protocol. Join never installs OpenCode: it says
      what is missing.

   ---
   ```

5. Replace:

   ```markdown
   |---|---|
   | Node dies mid-job | Lease expires and job → `READY`, `infra_retries+1`. More than 3 → `ESCALATED (INFRA)`. |
   | Node partitioned, keeps working | Its epoch is stale, so push and result get `409`. The node discards the worktree. |
   | Broker killed | On restart, leases get a grace period and nodes renew. Merged work is in the exchange repo and the database. Integration worktrees are rebuilt. |
   | Coordinator laptop sleeps | Nodes retry with jittered backoff, and running jobs carry on locally. On wake, grace and renewal apply. |
   ```

   with:

   ```markdown
   |---|---|
   | Node dies mid-job | Lease expires and job → `READY`, `infra_retries+1`. More than 3 → `ESCALATED (INFRA)`. |
   | Node partitioned, keeps working | Its lease expires and the job runs elsewhere at a new epoch. The old epoch's push and result get `409`; its next heartbeat reports the lease lost and the node aborts the job. |
   | Broker killed | On restart, leases get a grace period and nodes renew. Merged work is in the exchange repo and the database. Integration worktrees are rebuilt. |
   | Coordinator laptop sleeps | Nodes retry with jittered backoff, and running jobs carry on locally. On wake, grace and renewal apply. |
   ```

6. Replace:

   ```markdown
   | Budget exhausted | Run `PAUSED`. Panel and `/swarm status` say why. `/swarm resume --budget +$20`. |
   | Provider rate-limited | Per-provider cap; failed requests back off inside the runner. Repeated 429s lower that provider's cap automatically for the run. |
   | Node version mismatch | No leases. `doctor` prints the upgrade command. |

   ---
   ```

   with:

   ```markdown
   | Budget exhausted | Run `PAUSED`. Panel and `/swarm status` say why. `/swarm resume --budget +$20`. |
   | Provider rate-limited | Per-provider cap; failed requests back off inside the runner. Repeated 429s lower that provider's cap automatically for the run. |
   | Node version mismatch | Protocol mismatch: `426` on every request, so no leases; the node stops and prints the upgrade command, as does `doctor`. |
   | Node revoked | `401` on its next request: no fetch, push or lease. Its leases are requeued at once and the node process stops. |

   ---
   ```

7. Replace:

   ```markdown
   smart-HTTP with the ref ACL, partial-clone workspaces, dependency cache,
   `join` / `doctor` / `invite`, protocol versioning.
   *Exit:* local node plus 2 remote Linux/macOS nodes. Pulling a node's network
   mid-job leads to the job being reaped and re-run, and the stale push being
   ```

   with:

   ```markdown
   smart-HTTP with the ref ACL, partial-clone workspaces, dependency cache,
   `join` / `doctor` / `invite`, protocol versioning.
   Plan: `docs/superagent/plans/2026-12-09-swarm-phase-3.md`.
   *Exit:* local node plus 2 remote Linux/macOS nodes. Pulling a node's network
   mid-job leads to the job being reaped and re-run, and the stale push being
   ```

Edit `README.md`:

1. Replace:

   ```markdown
   durable, distributed swarm execution backend for [OpenCode](https://opencode.ai).**

   > **Status: phase 1, alpha.** Superswarm runs an approved plan as a durable
   > swarm run on one machine: parallel OpenCode workers, a review of every
   > task, a serialized merge queue, and restarts that redo no merged work. See
   > [docs/swarm.md](docs/swarm.md). Remote nodes and epics are later phases of
   > the [design](docs/specs/2026-12-09-superswarm-design.md).
   >
   > - **OpenCode only.** The swarm layer targets OpenCode. Superagent's Claude
   ```

   with:

   ```markdown
   durable, distributed swarm execution backend for [OpenCode](https://opencode.ai).**

   > **Status: phase 3, alpha.** Superswarm runs an approved plan as a durable
   > swarm run: parallel OpenCode workers, a review of every task, a serialized
   > merge queue, and restarts that redo no merged work. Large plans split into
   > epics with leads, contracts and budgets, and other machines you control
   > can join as remote nodes. See [docs/swarm.md](docs/swarm.md) and the
   > [design](docs/specs/2026-12-09-superswarm-design.md).
   >
   > - **OpenCode only.** The swarm layer targets OpenCode. Superagent's Claude
   ```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/swarm/opencode-command.test.mjs && bash tests/opencode/run-tests.sh`
Expected: PASS.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint && npm run format:check
git add .opencode/lib/swarm-command.js tests/swarm/opencode-command.test.mjs skills/swarm-execution/SKILL.md docs/swarm.md docs/specs/2026-12-09-superswarm-design.md README.md
git commit -m "docs(swarm): document remote nodes; keep join tokens out of /swarm"
```

---

### Task 13: Verification on real machines

**Files:**
- Modify: `docs/swarm.md` (the "Verified against" section)

This task is manual. It needs three machines on one network: the
**broker** (this repository, OpenCode for the local node) and two
**nodes**, Linux or macOS, each with Node 22.13+, git 2.38+ and an OpenCode
2 server with superswarm as its plugin and a working model provider. If
they are not available, stop here and report it. Do not fake the result.

- [ ] **Step 1: Invite**

On the broker, in a test repository with a committed 8-task plan (the
phase 1 Task 18 plan will do, doubled):

```bash
<repo>/swarm/cli.js doctor
<repo>/swarm/cli.js invite --host <broker LAN or Tailscale address> --uses 2 --ttl 2h
```

Expected: `doctor` all `ok` (including `openssl`); `invite` prints a
`join` command.

- [ ] **Step 2: Join two nodes**

On each node, run the printed command, with `--name node-a` and
`--name node-b`. Answer `y`. Expected: the profile is right for the
machine, and the node says it is working. Then on each node, in a second
terminal: `superswarm doctor` shows `node node-a: <url>: broker superswarm
<version>`. On the broker: `superswarm nodes` lists both `ONLINE`.

- [ ] **Step 3: Run across three machines**

```bash
<repo>/swarm/cli.js start docs/plan.md
<repo>/swarm/cli.js wait --timeout 3600
<repo>/swarm/cli.js status --json
```

Expected: `DONE`; the `LEASED` events show jobs on the local node and on
both remote nodes.

- [ ] **Step 4: Pull a node's network mid-job**

Start the run again (a new plan copy). While node-a holds an `IMPLEMENT`
job (`status` lists it under "running"), disconnect node-a from the network
(Wi-Fi off, or `sudo ip link set <if> down`) for longer than
`swarm.leaseMs` (90 s). Expected: the job's `LEASE_EXPIRED` event, the job
leased again by node-b or the local node, and the run finishing. Reconnect
node-a. Expected: its log shows the lost lease or a refused push, and the
broker's `.swarm/broker.log` shows `refused a push from node node-a` or no
push at all; nothing from node-a's old epoch reaches the run branch.

- [ ] **Step 5: Revoke**

On the broker: `superswarm nodes revoke node-b`. Expected: node-b's process
stops with "no longer accepts this node". On node-b:
`git ls-remote <url>/git/exchange.git` run inside
`~/.superswarm/cache/*.git` fails with an HTTP 401.

- [ ] **Step 6: Record the result**

Replace the body of the "Verified against" section of `docs/swarm.md` with
the OpenCode and git versions and operating system of each machine, the
date, and one line per step above: passed, or what failed and what was
changed. Then:

```bash
git add docs/swarm.md swarm
git commit -m "docs(swarm): record phase 3 verification on real machines"
```
