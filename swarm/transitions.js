// @ts-check
/**
 * The task and epic state machine: what a finished job, a merge or an
 * integration means. Superagent's policy lives here: review after every
 * task, fix rounds 1–3 resume the implementer, 4–5 go to implementer-deep,
 * then the lead rules (ADJUDICATE) and, failing that, a human; one final
 * review with one final fix round per epic. Epics start when the epics
 * they depend on are integrated, and plan themselves (PLAN_EPIC) if the run
 * plan did not name a task plan.
 */
import { globMatches, globsOverlap } from '../core/ownership.js';
import { parsePlan, criticalPathLengths } from './plan.js';
import { checkEpicPlan, globWithin } from './run-plan.js';
import { leadDecisionProblems, architectDecisionProblems } from './decisions.js';
import {
  AGENT_FOR,
  REVIEW_BOOST,
  JUDGMENT_PRIORITY,
  EPIC_WEIGHT,
  emit,
  finalFixGlobs,
  insertJob,
  setTask,
  setEpic,
  setRun,
  getTask,
  getEpic,
  getRun,
  budgetUse,
  escalateTask,
  escalateEpic,
  checkRunStall,
  implementInput,
  insertTasks,
  releaseReadyTasks,
  startEpic,
  planEpicJob,
  runContracts,
  UNMERGED_WORK,
} from './records.js';

/** @typedef {import('./store.js').Store} Store */

export const MAX_FIX_ROUNDS = 5;
export const RESUME_ROUNDS = 3;

const firstLine = (/** @type {unknown} */ text) =>
  String(text ?? '')
    .trim()
    .split('\n')[0]
    .slice(0, 200);

/** @param {Store} store @param {number} at @param {any} task @param {any} job */
const queueReview = (store, at, task, job) => {
  const kind = task.fix_round > 0 ? 'RE_REVIEW' : 'REVIEW';
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind,
    agent: AGENT_FOR[kind],
    priority: task.priority + REVIEW_BOOST,
    input: {
      n: task.n,
      title: task.title,
      brief: task.brief,
      base: task.fork_sha,
      head: task.head_sha,
      report: task.report,
      findings: kind === 'RE_REVIEW' ? task.findings : null,
      fixBase: kind === 'RE_REVIEW' ? job.input.startSha : null,
    },
  });
};

/** @param {Store} store @param {number} at @param {any} task @param {string} findings */
const needsFix = (store, at, task, findings) => {
  const round = task.fix_round + 1;
  if (round > MAX_FIX_ROUNDS) {
    setTask(store, at, task.id, { findings });
    escalateTask(store, at, task.id, `still failing after ${MAX_FIX_ROUNDS} fix rounds`);
    return;
  }
  const resume = round <= RESUME_ROUNDS && Boolean(task.agent_session);
  setTask(store, at, task.id, { status: 'FIXING', fix_round: round, findings });
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind: 'FIX',
    agent: round <= RESUME_ROUNDS ? AGENT_FOR.FIX : AGENT_FOR.FIX_DEEP,
    priority: task.priority + REVIEW_BOOST,
    input: {
      ...implementInput(store, task),
      startSha: task.head_sha ?? task.fork_sha,
      forkSha: task.fork_sha,
      round,
      findings,
      resumeSession: resume ? task.agent_session : null,
      preferNode: resume ? task.agent_node : null,
    },
  });
  emit(store, at, task.run_id, 'TASK', task.id, 'FIX_ROUND', { round });
};

/** IMPLEMENT and FIX results. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onWrite = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || ['CANCELLED', 'ESCALATED'].includes(task.status)) return;
  const fields = {
    agent_session: r.sessionID ?? task.agent_session,
    agent_node: job.lease_node ?? task.agent_node,
    report: r.report ?? task.report,
    head_sha: r.headSha ?? task.head_sha,
  };
  const updated = { ...task, ...fields };
  if (r.outcome === 'done') {
    setTask(store, at, task.id, { ...fields, status: 'IN_REVIEW' });
    queueReview(store, at, updated, job);
    return;
  }
  setTask(store, at, task.id, fields);
  if (r.outcome === 'blocked') {
    escalateTask(store, at, task.id, `the implementer is blocked: ${firstLine(r.report)}`);
    return;
  }
  const fallback =
    r.outcome === 'timeout'
      ? 'The job hit its time limit before it finished.'
      : `The job ended with outcome "${r.outcome}".`;
  needsFix(store, at, updated, r.findings || fallback);
};

/** REVIEW and RE_REVIEW results. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onReview = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'IN_REVIEW') return;
  if (r.outcome === 'approve') {
    setTask(store, at, task.id, { status: 'QUEUED', queued_at: at, findings: null });
    emit(store, at, task.run_id, 'TASK', task.id, 'APPROVED');
    return;
  }
  needsFix(store, at, task, r.findings || 'The reviewer gave no verdict.');
};

/** FINAL_REVIEW results, for both the first review and the re-review. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onFinalReview = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || !['FINAL_REVIEW', 'FINAL_RE_REVIEW'].includes(epic.status)) return;
  if (epic.status === 'FINAL_RE_REVIEW' || r.outcome === 'approve') {
    if (r.outcome !== 'approve') {
      emit(store, at, epic.run_id, 'EPIC', epic.id, 'RULING', {
        ruling:
          'Residual final-review findings parked after the one final fix round — superagent policy ' +
          '— they need a human look before this branch merges',
        findings: r.findings,
      });
    }
    setEpic(store, at, epic.id, { status: 'INTEGRATING' });
    return;
  }
  const writeGlobs = finalFixGlobs(store, epic.id);
  setEpic(store, at, epic.id, { status: 'FINAL_FIX', final_findings: r.findings });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'FINAL_FIX',
    agent: AGENT_FOR.FINAL_FIX,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      findings: r.findings,
      startSha: epic.tip_sha,
      forkSha: epic.tip_sha,
      writeGlobs,
      protectedGlobs: runContracts(store, epic.run_id),
      verify: epic.verify_cmd ?? null,
    },
  });
};

/** @param {Store} store @param {number} at @param {any} job @param {any} r */
const onFinalFix = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || epic.status !== 'FINAL_FIX') return;
  if (r.outcome !== 'done' || !r.headSha) {
    escalateEpic(
      store,
      at,
      epic.id,
      `the final fix did not pass (${r.outcome}): ${firstLine(r.findings ?? r.report)}`,
    );
    return;
  }
  setEpic(store, at, epic.id, { status: 'FINAL_RE_REVIEW', final_head: r.headSha });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    kind: 'FINAL_REVIEW',
    agent: AGENT_FOR.FINAL_RE_REVIEW,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      base: epic.tip_sha,
      head: r.headSha,
      findings: epic.final_findings,
      report: r.report,
      stage: 're-review',
    },
  });
};

/** PLAN_EPIC: the lead's task plan, already approved by plan-reviewer on the node. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onPlanEpic = (store, at, job, r) => {
  const epic = getEpic(store, job.epic_id);
  if (!epic || epic.status !== 'PLANNING') return;
  if (r.outcome !== 'approved') {
    escalateEpic(
      store,
      at,
      epic.id,
      `its task plan was not approved after ${r.rounds ?? '?'} round(s): ${firstLine(r.findings)}`,
    );
    return;
  }
  let plan;
  try {
    plan = parsePlan(r.planText);
  } catch (error) {
    escalateEpic(
      store,
      at,
      epic.id,
      `the lead's task plan does not parse: ${/** @type {Error} */ (error).message}`,
    );
    return;
  }
  const problems = checkEpicPlan(plan, {
    writeGlobs: JSON.parse(epic.write_globs),
    contracts: runContracts(store, epic.run_id),
  });
  if (problems.length) {
    escalateEpic(store, at, epic.id, `the lead's task plan breaks the run plan: ${problems[0]}`);
    return;
  }
  insertTasks(store, at, {
    runId: epic.run_id,
    epicId: epic.id,
    tasks: plan.tasks,
    basePriority: (epic.priority - 1) * EPIC_WEIGHT,
    lengths: criticalPathLengths(plan.tasks),
  });
  setEpic(store, at, epic.id, { status: 'EXECUTING', plan_text: r.planText });
  emit(store, at, epic.run_id, 'EPIC', epic.id, 'PLANNED', {
    tasks: plan.tasks.length,
    rounds: r.rounds ?? 1,
  });
  releaseReadyTasks(store, at, epic.id);
};

/**
 * Start a task again from the epic's tip with fresh state, optionally with
 * changed fields (a revised brief).
 * @param {Store} store @param {number} at @param {any} task @param {Record<string, unknown>} [fields]
 */
const restartTask = (store, at, task, fields = {}) => {
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE task_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    task.id,
  );
  const next = {
    ...fields,
    status: 'READY',
    reason: null,
    fix_round: 0,
    fork_sha: null,
    head_sha: null,
    agent_session: null,
    agent_node: null,
    report: null,
    findings: null,
    queued_at: null,
  };
  setTask(store, at, task.id, next);
  insertJob(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    taskId: task.id,
    kind: 'IMPLEMENT',
    agent: AGENT_FOR.IMPLEMENT,
    priority: task.priority,
    input: implementInput(store, { ...task, ...next }),
  });
};

/** Replace `task` with `parts`, run in order; its dependents wait for the last part. @param {Store} store @param {number} at @param {any} task @param {import('./decisions.js').SplitTask[]} parts */
const splitTask = (store, at, task, parts) => {
  const maxN = store.get('SELECT MAX(n) AS m FROM tasks WHERE epic_id = ?', task.epic_id).m;
  const ids = insertTasks(store, at, {
    runId: task.run_id,
    epicId: task.epic_id,
    tasks: parts.map((p, i) => ({
      n: maxN + 1 + i,
      title: p.title,
      brief: p.brief,
      writeGlobs: [...new Set(p.files)],
      readGlobs: [],
      verify: p.verify === undefined ? task.verify_cmd : p.verify,
      deps: i ? [maxN + i] : [],
    })),
    basePriority: task.priority - 1,
    lengths: new Map(),
  });
  const last = ids.get(maxN + parts.length);
  store.run(
    'UPDATE task_deps SET depends_on_task_id = ? WHERE depends_on_task_id = ?',
    last,
    task.id,
  );
  setTask(store, at, task.id, {
    status: 'CANCELLED',
    reason: `split by the lead into tasks ${maxN + 1}–${maxN + parts.length}`,
  });
  releaseReadyTasks(store, at, task.epic_id);
};

/** The lead gave up on an epic: stop all of it and wait for a human. @param {Store} store @param {number} at @param {string} epicId @param {string} reason */
const abortEpic = (store, at, epicId, reason) => {
  const epic = getEpic(store, epicId);
  setEpic(store, at, epicId, { status: 'ABORTED', reason });
  store.run(
    `UPDATE jobs SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND status IN ('BLOCKED', 'READY', 'LEASED')`,
    at,
    epicId,
  );
  store.run(
    `UPDATE tasks SET status = 'CANCELLED', updated_at = ?
     WHERE epic_id = ? AND status NOT IN ('MERGED', 'CANCELLED')`,
    at,
    epicId,
  );
  emit(store, at, epic.run_id, 'EPIC', epicId, 'ABORTED', { reason });
};

/** How many contract changes a run has published, so a decision can tell it read stale contracts. @param {Store} store @param {string} runId */
const contractVersion = (store, runId) =>
  store.get(
    "SELECT COUNT(*) AS c FROM events WHERE run_id = ? AND type = 'CONTRACT_CHANGED'",
    runId,
  ).c;

/** ADJUDICATE: the lead's ruling on an escalated task. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onAdjudicate = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'ESCALATED') return;
  const was = job.input.reason;
  const human = (/** @type {string} */ why) =>
    escalateTask(store, at, task.id, why, { adjudicate: false });
  const d = r.decision;
  const problems = d === null && r.problems?.length ? r.problems : leadDecisionProblems(d);
  if (problems.length) {
    human(`${was}; the lead's ruling was invalid: ${problems[0]}`);
    return;
  }
  const epic = getEpic(store, task.epic_id);
  const epicGlobs = JSON.parse(epic.write_globs);
  const contracts = runContracts(store, task.run_id);
  const outside = (/** @type {string[]} */ files) =>
    files.filter(
      (f) =>
        contracts.some((c) => globMatches(f, c) || globMatches(c, f)) || !globWithin(f, epicGlobs),
    );
  const ruling = (/** @type {Record<string, unknown>} */ extra = {}) =>
    emit(store, at, task.run_id, 'TASK', task.id, 'RULING', {
      by: 'lead',
      task: task.n,
      epic: epic.slug,
      decision: d.decision,
      ruling: d.ruling ?? d.reason,
      escalation: was,
      ...extra,
    });

  switch (d.decision) {
    case 'revise_task': {
      const files = d.files ?? JSON.parse(task.write_globs);
      const bad = outside(files);
      if (bad.length) {
        human(
          `${was}; the lead's revised task would write ${bad.join(', ')}, outside epic ${epic.slug}`,
        );
        return;
      }
      ruling();
      restartTask(store, at, task, {
        brief: d.brief,
        write_globs: JSON.stringify([...new Set(files)]),
        verify_cmd: d.verify === undefined ? task.verify_cmd : d.verify,
      });
      return;
    }
    case 'split_task': {
      const bad = d.tasks.flatMap((/** @type {any} */ t) => outside(t.files));
      if (bad.length) {
        human(`${was}; the lead's split would write ${bad.join(', ')}, outside epic ${epic.slug}`);
        return;
      }
      ruling({ into: d.tasks.map((/** @type {any} */ t) => t.title) });
      splitTask(store, at, task, d.tasks);
      return;
    }
    case 'accept': {
      if (!task.head_sha) {
        human(`${was}; the lead accepted the task as it is, but it has no commits to merge`);
        return;
      }
      if (/^merge conflict/.test(was)) {
        human(`${was}; the lead accepted a merge conflict, which needs the plan fixed`);
        return;
      }
      // Escalating gave up the task's write lock; another task, or an epic's
      // running final fix, may hold it now (the scheduler's lock holders).
      const globs = /** @type {string[]} */ (JSON.parse(task.write_globs));
      const overlaps = (/** @type {string[]} */ held) =>
        held.some((h) => globs.some((g) => globsOverlap(g, h)));
      const holder = store
        .all(
          `SELECT n, write_globs FROM tasks WHERE id != ? AND status IN (${UNMERGED_WORK.map(() => '?').join(', ')})`,
          task.id,
          ...UNMERGED_WORK,
        )
        .find((o) => overlaps(JSON.parse(o.write_globs)));
      const finalFix = holder
        ? null
        : store
            .all(
              `SELECT e.slug, j.input_json FROM jobs j JOIN epics e ON e.id = j.epic_id
               WHERE j.status = 'LEASED' AND j.kind = 'FINAL_FIX'`,
            )
            .find((f) => overlaps(JSON.parse(f.input_json).writeGlobs ?? []));
      if (holder) {
        human(
          `${was}; the lead accepted the task, but task ${holder.n} now holds its files; retry this task after task ${holder.n} merges`,
        );
        return;
      }
      if (finalFix) {
        human(
          `${was}; the lead accepted the task, but epic ${finalFix.slug}'s final fix now holds its files; retry this task after that fix lands`,
        );
        return;
      }
      ruling();
      setTask(store, at, task.id, { status: 'QUEUED', queued_at: at, reason: null });
      return;
    }
    case 'contract_change': {
      ruling({ request: d.request });
      setTask(store, at, task.id, {
        reason: `waiting for the architect: ${firstLine(d.request)}`,
      });
      insertJob(store, at, {
        runId: task.run_id,
        epicId: epic.id,
        taskId: task.id,
        kind: 'ARCHITECT_DECISION',
        agent: AGENT_FOR.ARCHITECT_DECISION,
        priority: JUDGMENT_PRIORITY,
        input: {
          request: d.request,
          leadRuling: d.ruling,
          contracts,
          epic: { slug: epic.slug, title: epic.title },
          task: { n: task.n, title: task.title },
          runPlan: getRun(store, task.run_id).plan_path,
          startSha: epic.tip_sha,
          contractVersion: contractVersion(store, task.run_id),
        },
      });
      return;
    }
    case 'abort_epic': {
      ruling();
      abortEpic(store, at, epic.id, `the lead aborted it: ${firstLine(d.reason)}`);
      return;
    }
  }
};

/** ARCHITECT_DECISION: approve a contract change (the merge queue applies it) or reject it. @param {Store} store @param {number} at @param {any} job @param {any} r */
const onArchitect = (store, at, job, r) => {
  const task = getTask(store, job.task_id);
  if (!task || task.status !== 'ESCALATED') return;
  const human = (/** @type {string} */ why) =>
    escalateTask(store, at, task.id, why, { adjudicate: false });
  const d = r.decision;
  const problems = d === null && r.problems?.length ? r.problems : architectDecisionProblems(d);
  if (problems.length) {
    human(`the architect's decision was invalid: ${problems[0]}`);
    return;
  }
  const run = getRun(store, task.run_id);
  const ruling = () =>
    emit(store, at, task.run_id, 'TASK', task.id, 'RULING', {
      by: 'architect',
      task: task.n,
      epic: job.input.epic?.slug,
      decision: d.decision,
      ruling: d.ruling,
      escalation: task.reason,
      request: job.input.request,
    });
  if (d.decision === 'reject') {
    ruling();
    human(`the architect rejected the contract change: ${firstLine(d.ruling)}`);
    return;
  }
  const contracts = runContracts(store, task.run_id);
  const stray = d.files.filter((/** @type {any} */ f) => !contracts.includes(f.path));
  if (stray.length) {
    human(
      `the architect's change touches files that are not contracts: ${stray.map((/** @type {any} */ f) => f.path).join(', ')}`,
    );
    return;
  }
  if (run.pending_contract) {
    human('another contract change is still being applied; retry this task after it lands');
    return;
  }
  if (
    job.input.contractVersion !== undefined &&
    job.input.contractVersion !== contractVersion(store, run.id)
  ) {
    human(
      'the contracts changed while the architect was deciding; retry this task to ask again against the current contracts',
    );
    return;
  }
  ruling();
  setRun(store, at, run.id, {
    pending_contract: JSON.stringify({
      jobId: job.id,
      taskId: task.id,
      files: d.files,
      ruling: d.ruling,
    }),
  });
  setTask(store, at, task.id, { reason: 'contract change approved; waiting for the merge queue' });
};

const HANDLERS =
  /** @type {Record<string, (store: Store, at: number, job: any, r: any) => void>} */ ({
    IMPLEMENT: onWrite,
    FIX: onWrite,
    REVIEW: onReview,
    RE_REVIEW: onReview,
    FINAL_REVIEW: onFinalReview,
    FINAL_FIX: onFinalFix,
    PLAN_EPIC: onPlanEpic,
    ADJUDICATE: onAdjudicate,
    ARCHITECT_DECISION: onArchitect,
  });

/** Apply a finished job's result. Runs inside the scheduler's transaction. */
export const applyJobResult = (
  /** @type {{ store: Store, at: number, job: any, result: any }} */ { store, at, job, result },
) => {
  const handler = HANDLERS[job.kind];
  if (!handler) throw new Error(`no transition for ${job.kind} jobs`);
  handler(store, at, job, result);
  checkRunStall(store, at, job.run_id);
};

/** @param {Store} store @param {number} at @param {string} epicId */
const maybeFinishEpic = (store, at, epicId) => {
  const epic = getEpic(store, epicId);
  if (epic.status !== 'EXECUTING') return;
  const counts = store.get(
    `SELECT SUM(status = 'MERGED') AS merged, COUNT(*) AS total FROM tasks
     WHERE epic_id = ? AND status != 'CANCELLED'`,
    epicId,
  );
  if (!counts.total || counts.merged !== counts.total) return;
  setEpic(store, at, epicId, { status: 'FINAL_REVIEW' });
  insertJob(store, at, {
    runId: epic.run_id,
    epicId,
    kind: 'FINAL_REVIEW',
    agent: AGENT_FOR.FINAL_REVIEW,
    priority: REVIEW_BOOST * 2,
    input: {
      title: epic.title,
      base: epic.fork_sha,
      head: epic.tip_sha,
      stage: 'review',
      tasks: store
        .all(
          "SELECT n, title FROM tasks WHERE epic_id = ? AND status = 'MERGED' ORDER BY n",
          epicId,
        )
        .map((t) => `${t.n}. ${t.title}`),
    },
  });
};

/** Record what the merge queue did with a task. @param {Store} store @param {number} at @param {string} taskId @param {any} result */
export const applyMergeResult = (store, at, taskId, result) =>
  store.tx(() => {
    const task = getTask(store, taskId);
    if (!task || task.status !== 'QUEUED') return;
    if (result.ok) {
      setTask(store, at, taskId, { status: 'MERGED' });
      setEpic(store, at, task.epic_id, { tip_sha: result.mergeSha });
      emit(store, at, task.run_id, 'TASK', taskId, 'MERGED', { mergeSha: result.mergeSha });
      releaseReadyTasks(store, at, task.epic_id);
      maybeFinishEpic(store, at, task.epic_id);
    } else if (result.conflict) {
      escalateTask(
        store,
        at,
        taskId,
        `merge conflict in ${result.files.join(', ')}: the plan's disjoint-files claim was wrong`,
      );
    } else if (result.verifyFailed) {
      needsFix(store, at, task, `The merged tree failed its check:\n${result.output}`);
    } else {
      escalateTask(store, at, taskId, `integration error: ${firstLine(result.error)}`);
    }
    checkRunStall(store, at, task.run_id);
  });

/** Record an epic's integration into the run branch. @param {Store} store @param {number} at @param {string} epicId @param {any} result */
export const applyIntegrateResult = (store, at, epicId, result) =>
  store.tx(() => {
    const epic = getEpic(store, epicId);
    if (!epic || epic.status !== 'INTEGRATING') return { runDone: false };
    if (!result.ok) {
      escalateEpic(store, at, epicId, `integration failed: ${firstLine(result.output)}`);
      return { runDone: false };
    }
    setEpic(store, at, epicId, {
      status: 'INTEGRATED',
      tip_sha: result.tipSha ?? epic.tip_sha,
      run_sha: result.runSha,
      integrated_at: at,
    });
    emit(store, at, epic.run_id, 'EPIC', epicId, 'INTEGRATED', { runSha: result.runSha });
    for (const { epic_id: id } of store.all(
      'SELECT epic_id FROM epic_deps WHERE depends_on_epic_id = ?',
      epicId,
    )) {
      const waiting = store.get(
        `SELECT COUNT(*) AS c FROM epic_deps d JOIN epics e ON e.id = d.depends_on_epic_id
         WHERE d.epic_id = ? AND e.status != 'INTEGRATED'`,
        id,
      ).c;
      if (!waiting && getEpic(store, id).status === 'BLOCKED')
        startEpic(store, at, id, result.runSha);
    }
    const open = store.get(
      "SELECT COUNT(*) AS c FROM epics WHERE run_id = ? AND status != 'INTEGRATED'",
      epic.run_id,
    ).c;
    if (open > 0) return { runDone: false };
    setRun(store, at, epic.run_id, { status: 'DONE', reason: null });
    emit(store, at, epic.run_id, 'RUN', epic.run_id, 'DONE', { runSha: result.runSha });
    return { runDone: true };
  });

/** @param {Store} store @param {number} at @param {string} runId */
const resumeIfPaused = (store, at, runId) => {
  const run = getRun(store, runId);
  // A run paused for its budget resumes only when a human raises the budget.
  if (run?.status === 'PAUSED' && !(budgetUse(run)?.fraction >= 1)) {
    setRun(store, at, runId, { status: 'EXECUTING', reason: null });
    emit(store, at, runId, 'RUN', runId, 'RESUMED');
  }
};

/** Retry an escalated task from scratch, or an escalated epic from its final review. @param {Store} store @param {number} at @param {string} id */
export const retryEntity = (store, at, id) =>
  store.tx(() => {
    const task = getTask(store, id);
    if (task) {
      if (task.status !== 'ESCALATED') {
        throw new Error(`task ${task.n} is ${task.status}; only an escalated task can be retried`);
      }
      const pending = getRun(store, task.run_id)?.pending_contract;
      if (pending && JSON.parse(pending).taskId === id) {
        throw Object.assign(
          new Error(
            `task ${task.n} is waiting for its approved contract change; it restarts on its own once the change lands`,
          ),
          { status: 409 },
        );
      }
      restartTask(store, at, task, { adjudications: 0 });
      emit(store, at, task.run_id, 'TASK', id, 'RETRIED');
      resumeIfPaused(store, at, task.run_id);
      return { kind: /** @type {const} */ ('task'), n: task.n };
    }
    const epic = getEpic(store, id);
    if (epic) {
      if (epic.status !== 'ESCALATED') {
        throw new Error(
          `epic ${epic.slug} is ${epic.status}; only an escalated epic can be retried`,
        );
      }
      const planned = store.get('SELECT COUNT(*) AS c FROM tasks WHERE epic_id = ?', id).c > 0;
      if (!planned) {
        setEpic(store, at, id, { status: 'PLANNING', reason: null });
        insertJob(store, at, planEpicJob(store, getEpic(store, id)));
        emit(store, at, epic.run_id, 'EPIC', id, 'RETRIED');
        resumeIfPaused(store, at, epic.run_id);
        return { kind: /** @type {const} */ ('epic'), replanned: true };
      }
      setEpic(store, at, id, {
        status: 'FINAL_REVIEW',
        reason: null,
        final_head: null,
        final_findings: null,
      });
      insertJob(store, at, {
        runId: epic.run_id,
        epicId: id,
        kind: 'FINAL_REVIEW',
        agent: AGENT_FOR.FINAL_REVIEW,
        priority: REVIEW_BOOST * 2,
        input: { title: epic.title, base: epic.fork_sha, head: epic.tip_sha, stage: 'review' },
      });
      emit(store, at, epic.run_id, 'EPIC', id, 'RETRIED');
      resumeIfPaused(store, at, epic.run_id);
      return { kind: /** @type {const} */ ('epic') };
    }
    throw new Error(`no task or epic with id ${id}`);
  });

/** The oldest approved task waiting to merge. @param {Store} store */
export const nextMergeCandidate = (store) =>
  store.get(
    `SELECT t.* FROM tasks t JOIN runs r ON r.id = t.run_id
     WHERE t.status = 'QUEUED' AND r.status IN ('EXECUTING', 'PAUSED')
     ORDER BY t.queued_at, t.id LIMIT 1`,
  );

/** An epic ready to integrate into its run branch. @param {Store} store */
export const nextIntegration = (store) =>
  store.get(
    `SELECT e.* FROM epics e JOIN runs r ON r.id = e.run_id
     WHERE e.status = 'INTEGRATING' AND r.status IN ('EXECUTING', 'PAUSED')
     ORDER BY e.updated_at, e.id LIMIT 1`,
  );

/** A run with an approved contract change for the merge queue to apply. @param {Store} store */
export const nextContractChange = (store) =>
  store.get(
    `SELECT * FROM runs WHERE pending_contract IS NOT NULL AND status IN ('EXECUTING', 'PAUSED')
     ORDER BY updated_at, id LIMIT 1`,
  );

/**
 * Record what the merge queue did with an approved contract change: on
 * success the running epics' new tips, and the task that asked for it
 * starts again on top of the change.
 * @param {Store} store @param {number} at @param {string} runId
 * @param {{ ok: true, runSha: string, epicTips: Record<string, string> } | { ok: false, output: string }} result
 */
export const applyContractResult = (store, at, runId, result) =>
  store.tx(() => {
    const run = getRun(store, runId);
    if (!run?.pending_contract) return;
    const pending = JSON.parse(run.pending_contract);
    setRun(store, at, runId, { pending_contract: null });
    const task = getTask(store, pending.taskId);
    if (result.ok) {
      for (const [epicId, sha] of Object.entries(result.epicTips))
        setEpic(store, at, epicId, { tip_sha: sha });
      emit(store, at, runId, 'RUN', runId, 'CONTRACT_CHANGED', {
        runSha: result.runSha,
        files: pending.files.map((/** @type {any} */ f) => f.path),
        ruling: pending.ruling,
      });
      if (task?.status === 'ESCALATED') restartTask(store, at, task);
    } else {
      emit(store, at, runId, 'RUN', runId, 'CONTRACT_CHANGE_FAILED', { output: result.output });
      if (task?.status === 'ESCALATED') {
        escalateTask(
          store,
          at,
          task.id,
          `the approved contract change could not be applied: ${firstLine(result.output)}`,
          { adjudicate: false },
        );
      }
    }
    checkRunStall(store, at, runId);
  });
