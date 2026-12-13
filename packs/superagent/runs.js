// @ts-check
/**
 * The superagent workflow's run hooks: what the engine asks the pack when a
 * run starts, when a job is leased or gives up, when a run is cancelled,
 * and when someone asks for its status. These used to live inline in the
 * scheduler and the broker; the queries and their order are unchanged.
 */
import fs from 'node:fs';
import {
  globsOverlap,
  commitFiles,
  createRunRefs,
  epicBranch,
  stackBranch,
  publishStack,
  newId,
} from '../../swarm/pack-api.js';
import { parsePlan, criticalPathLengths } from './plan.js';
import {
  isRunPlan,
  parseRunPlan,
  flatRunPlan,
  checkEpicPlan,
  epicChainLengths,
} from './run-plan.js';
import { retryEntity } from './transitions.js';
import {
  WRITE_KINDS,
  UNMERGED_WORK,
  EPIC_WEIGHT,
  emit,
  setTask,
  getTask,
  getEpic,
  escalateTask,
  escalateEpic,
  checkRunStall,
  insertTasks,
  startEpic,
} from './records.js';

/** @typedef {any} Store */

/**
 * Read a plan: a run plan of epics (with any task plans it names), or a
 * flat plan, which runs as one epic. `insideRepo` resolves a path the plan
 * names and refuses one outside the repository.
 * @param {string} abs @param {{ insideRepo: (p: string) => string }} o
 */
export const readPlan = (abs, { insideRepo }) => {
  const text = fs.readFileSync(abs, 'utf8');
  if (!isRunPlan(text)) {
    const plan = parsePlan(text);
    return { runPlan: flatRunPlan(plan), epicPlans: { main: plan }, flat: true };
  }
  const runPlan = parseRunPlan(text);
  /** @type {Record<string, import('./plan.js').Plan>} */
  const epicPlans = {};
  const contracts = runPlan.contracts.map((c) => c.path);
  for (const e of runPlan.epics) {
    if (!e.planPath) continue;
    const plan = parsePlan(fs.readFileSync(insideRepo(e.planPath), 'utf8'));
    const problems = checkEpicPlan(plan, { writeGlobs: e.writeGlobs, contracts });
    if (problems.length) throw new Error(`epic ${e.slug} (${e.planPath}): ${problems.join('; ')}`);
    epicPlans[e.slug] = plan;
  }
  return { runPlan, epicPlans, flat: false };
};

/**
 * Lay down the run's refs in the exchange repository: the contracts commit
 * (if the plan has contracts) on top of `baseSha`, the run branch and, for a
 * flat plan, its one epic branch. Returns what `initRun` needs and a summary.
 * @param {{ exchange: string, runId: string, baseSha: string, plan: ReturnType<typeof readPlan> }} o
 */
export const prepareRun = async ({ exchange, runId, baseSha, plan }) => {
  const { runPlan, epicPlans, flat } = plan;
  const runSha = runPlan.contracts.length
    ? await commitFiles({
        repo: exchange,
        parent: baseSha,
        files: runPlan.contracts,
        message: `superswarm: contracts for ${runId}`,
      })
    : baseSha;
  await createRunRefs({ exchange, runId, baseSha, runSha, epicSlug: flat ? 'main' : null });
  const tasks = Object.values(epicPlans).reduce((n, p) => n + p.tasks.length, 0);
  return {
    runSha,
    init: { runPlan, epicPlans },
    summary: { epics: runPlan.epics.length, tasks, contracts: runPlan.contracts.length },
  };
};

/** The log line for a started run. @param {{ epics: number, tasks: number }} s */
export const describeStart = (s) => `${s.epics} epic(s), ${s.tasks} task(s) planned`;

/** The run's policy, fixed when it starts. @param {any} swarm the `swarm` settings */
export const runOptions = (swarm) => ({
  adjudicate: swarm.adjudicate !== false,
  maxAdjudications: swarm.maxAdjudications ?? 2,
});

/**
 * Fill in a new run, inside the transaction that created its row. Give
 * `runPlan` (with `epicPlans` for epics whose task plan is already written)
 * for a run of epics, or `plan` for a flat plan, which runs as one epic.
 * `runSha` is the run branch's first commit.
 * @param {Store} store @param {number} at
 * @param {{
 *   runId: string, planPath: string, runSha: string,
 *   plan?: import('./plan.js').Plan,
 *   runPlan?: import('./run-plan.js').RunPlan,
 *   epicPlans?: Record<string, import('./plan.js').Plan>,
 * }} o
 */
export const initRun = (
  store,
  at,
  {
    runId,
    planPath,
    runSha,
    plan,
    runPlan = plan ? flatRunPlan(plan) : undefined,
    epicPlans = plan ? { main: plan } : {},
  },
) => {
  if (!runPlan) throw new Error('createRun needs a plan or a run plan');
  for (const c of runPlan.contracts)
    store.run('INSERT INTO contracts (run_id, glob) VALUES (?, ?)', runId, c.path);
  const chain = epicChainLengths(runPlan.epics);
  /** @type {Map<string, string>} */
  const epicIds = new Map();
  let taskCount = 0;
  for (const e of runPlan.epics) {
    const epicId = newId('epic');
    epicIds.set(e.slug, epicId);
    const weight = chain.get(e.slug) ?? 1;
    store.run(
      `INSERT INTO epics (id, run_id, slug, title, branch, fork_sha, tip_sha, status, goal, write_globs,
         verify_cmd, plan_path, priority, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'BLOCKED', ?, ?, ?, ?, ?, ?)`,
      epicId,
      runId,
      e.slug,
      e.title,
      epicBranch(runId, e.slug),
      runSha,
      runSha,
      e.goal,
      JSON.stringify(e.writeGlobs),
      e.verify,
      e.planPath,
      weight,
      at,
    );
    const tasks = epicPlans[e.slug]?.tasks;
    if (tasks?.length) {
      insertTasks(store, at, {
        runId,
        epicId,
        tasks,
        basePriority: (weight - 1) * EPIC_WEIGHT,
        lengths: criticalPathLengths(tasks),
      });
      taskCount += tasks.length;
    }
  }
  for (const e of runPlan.epics) {
    for (const d of e.deps)
      store.run('INSERT INTO epic_deps VALUES (?, ?)', epicIds.get(e.slug), epicIds.get(d));
  }
  emit(store, at, runId, 'RUN', runId, 'CREATED', {
    planPath,
    epics: runPlan.epics.length,
    tasks: taskCount,
  });
  for (const e of runPlan.epics.filter((x) => !x.deps.length)) {
    startEpic(store, at, /** @type {string} */ (epicIds.get(e.slug)), runSha);
  }
};

/** Write globs held by unmerged tasks (other than `exceptTaskId`) and running final fixes. @param {Store} store @param {string | null} exceptTaskId */
const heldLocks = (store, exceptTaskId) => [
  ...store
    .all(
      `SELECT id, write_globs FROM tasks WHERE status IN (${UNMERGED_WORK.map(() => '?').join(', ')})`,
      ...UNMERGED_WORK,
    )
    .filter((/** @type {any} */ row) => row.id !== exceptTaskId)
    .flatMap((/** @type {any} */ row) => JSON.parse(row.write_globs)),
  ...store
    .all("SELECT input_json FROM jobs WHERE status = 'LEASED' AND kind = 'FINAL_FIX'")
    .flatMap((/** @type {any} */ row) => JSON.parse(row.input_json).writeGlobs ?? []),
];

/**
 * True when `job` may not be leased now: it writes files another job holds.
 * @param {Store} store @param {any} job
 */
export const claimConflict = (store, job) => {
  if (!WRITE_KINDS.has(job.kind)) return false;
  const held = heldLocks(store, job.task_id);
  const globs = job.input.writeGlobs ?? [];
  return globs.some((/** @type {string} */ g) => held.some((h) => globsOverlap(g, h)));
};

/**
 * The input a job leases with, recording what leasing it starts.
 * @param {Store} store @param {number} at @param {any} job @param {string} nodeId
 */
export const prepareLease = (store, at, job, nodeId) => {
  if (job.kind === 'IMPLEMENT') {
    const task = getTask(store, job.task_id);
    const fork = task.fork_sha ?? getEpic(store, job.epic_id).tip_sha;
    setTask(store, at, task.id, { status: 'IMPLEMENTING', fork_sha: fork, agent_node: nodeId });
    return { ...job.input, startSha: fork, forkSha: fork };
  }
  if (job.kind === 'PLAN_EPIC') {
    // An approved contract change may have moved the epic while this waited.
    return { ...job.input, startSha: getEpic(store, job.epic_id).tip_sha };
  }
  return job.input;
};

/**
 * A job ran out of infrastructure retries: stop its task or epic for a
 * human (a lead cannot fix a flaky machine).
 * @param {Store} store @param {number} at @param {any} job @param {string} why
 */
export const onJobFailed = (store, at, job, why) => {
  if (job.task_id) escalateTask(store, at, job.task_id, why, { adjudicate: false });
  else if (job.epic_id) escalateEpic(store, at, job.epic_id, why);
};

/** Stop a cancelled run's tasks and epics; merged work stays. @param {Store} store @param {number} at @param {string} runId */
export const cancelRun = (store, at, runId) => {
  store.run(
    "UPDATE tasks SET status = 'CANCELLED', updated_at = ? WHERE run_id = ? AND status != 'MERGED'",
    at,
    runId,
  );
  store.run(
    "UPDATE epics SET status = 'ABORTED', updated_at = ? WHERE run_id = ? AND status != 'INTEGRATED'",
    at,
    runId,
  );
};

/** After a human resumes a run: pause it again if only escalations are left. */
export const afterResume = checkRunStall;

/** The run's tasks, epics and running jobs, for status. @param {Store} store @param {any} run */
export const describeRun = (store, run) => ({
  tasks: store.all(
    `SELECT t.id, t.n, t.title, t.status, t.reason, t.fix_round, e.slug AS epic
     FROM tasks t JOIN epics e ON e.id = t.epic_id WHERE t.run_id = ? ORDER BY e.priority DESC, e.slug, t.n`,
    run.id,
  ),
  epics: store.all(
    `SELECT e.id, e.slug, e.title, e.status, e.reason,
       (SELECT COUNT(*) FROM tasks t WHERE t.epic_id = e.id AND t.status = 'MERGED') AS merged,
       (SELECT COUNT(*) FROM tasks t WHERE t.epic_id = e.id AND t.status != 'CANCELLED') AS total
     FROM epics e WHERE e.run_id = ? ORDER BY e.priority DESC, e.slug`,
    run.id,
  ),
  leased: store.all(
    `SELECT j.id, j.kind, j.lease_node, j.lease_epoch, j.updated_at, t.n, e.slug AS epic
     FROM jobs j LEFT JOIN tasks t ON t.id = j.task_id LEFT JOIN epics e ON e.id = j.epic_id
     WHERE j.run_id = ? AND j.status = 'LEASED' ORDER BY j.updated_at`,
    run.id,
  ),
});

/** Retry an escalated task or epic. @param {Store} store @param {number} at @param {string} id */
export const retry = (store, at, id) => retryEntity(store, at, id);

/**
 * One branch per integrated epic, in the order they reached the run
 * branch, each at the run-branch commit that merged it: a stack of PRs
 * whose diffs are one epic each. Copied into the repository.
 * @param {{ store: Store, repoRoot: string, exchange: string, runId: string }} o
 */
export const stack = async ({ store, repoRoot, exchange, runId }) => {
  const run = store.get('SELECT * FROM runs WHERE id = ?', runId);
  if (!run) throw new Error(`no run ${runId}`);
  const integrated = store.all(
    `SELECT slug, title, run_sha FROM epics WHERE run_id = ? AND status = 'INTEGRATED'
     ORDER BY integrated_at, id`,
    runId,
  );
  if (!integrated.length) throw new Error(`no epic of run ${runId} has been integrated yet`);
  /** @type {{ branch: string, slug: string, title: string, sha: string }[]} */
  const layers = [];
  for (const e of integrated) {
    if (layers.at(-1)?.sha === e.run_sha) continue;
    layers.push({
      branch: stackBranch(runId, layers.length + 1, e.slug),
      slug: e.slug,
      title: e.title,
      sha: e.run_sha,
    });
  }
  await publishStack({ repoRoot, exchange, runId, layers });
  return { runId, status: run.status, base: run.base_ref ?? run.base_sha, layers };
};

/**
 * The panel's view of one run from the engine's status.
 * @param {any} run a run from `scheduler.status()` @param {number} at
 * @param {number} [version] the panel format (`PANEL_VERSION` in swarm/panel.js)
 */
export const panelSnapshot = (run, at, version = 1) => {
  if (!run) return null;
  const tasks = run.tasks.filter((/** @type {any} */ t) => t.status !== 'CANCELLED');
  return {
    version,
    at,
    id: run.id,
    status: run.status,
    reason: run.reason ?? null,
    merged: tasks.filter((/** @type {any} */ t) => t.status === 'MERGED').length,
    total: tasks.length,
    escalated: tasks.filter((/** @type {any} */ t) => t.status === 'ESCALATED').length,
    running: run.leased.length,
    spentUsd: run.spent_micros / 1e6,
    budgetUsd: run.budget?.usd ?? null,
    spentTokens: run.spent_tokens,
    budgetTokens: run.budget?.tokens ?? null,
    rulings: run.rulings?.length ?? 0,
    epics: run.epics.map((/** @type {any} */ e) => ({
      slug: e.slug,
      status: e.status,
      merged: e.merged ?? 0,
      total: e.total ?? 0,
    })),
  };
};
