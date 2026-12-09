// @ts-check
/**
 * The task and epic state machine: what a finished job, a merge or an
 * integration means. Superagent's policy lives here: review after every
 * task, fix rounds 1–3 resume the implementer, 4–5 go to implementer-deep,
 * then escalate; one final review with one final fix round per epic.
 */
import {
  AGENT_FOR,
  REVIEW_BOOST,
  emit,
  insertJob,
  setTask,
  setEpic,
  setRun,
  getTask,
  getEpic,
  getRun,
  escalateTask,
  escalateEpic,
  checkRunStall,
  implementInput,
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
      ...implementInput(task),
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
  const writeGlobs = [
    ...new Set(
      store
        .all('SELECT write_globs FROM tasks WHERE epic_id = ?', epic.id)
        .flatMap((t) => JSON.parse(t.write_globs)),
    ),
  ];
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
      verify: null,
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

const HANDLERS =
  /** @type {Record<string, (store: Store, at: number, job: any, r: any) => void>} */ ({
    IMPLEMENT: onWrite,
    FIX: onWrite,
    REVIEW: onReview,
    RE_REVIEW: onReview,
    FINAL_REVIEW: onFinalReview,
    FINAL_FIX: onFinalFix,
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

/** @param {Store} store @param {number} at @param {any} task */
const unblockDependents = (store, at, task) => {
  for (const { task_id: id } of store.all(
    'SELECT task_id FROM task_deps WHERE depends_on_task_id = ?',
    task.id,
  )) {
    const pending = store.get(
      `SELECT COUNT(*) AS c FROM task_deps d JOIN tasks t ON t.id = d.depends_on_task_id
       WHERE d.task_id = ? AND t.status != 'MERGED'`,
      id,
    ).c;
    const dependent = getTask(store, id);
    if (pending > 0 || dependent.status !== 'BLOCKED') continue;
    setTask(store, at, id, { status: 'READY' });
    insertJob(store, at, {
      runId: dependent.run_id,
      epicId: dependent.epic_id,
      taskId: id,
      kind: 'IMPLEMENT',
      agent: AGENT_FOR.IMPLEMENT,
      priority: dependent.priority,
      input: implementInput(dependent),
    });
  }
};

/** @param {Store} store @param {number} at @param {string} epicId */
const maybeFinishEpic = (store, at, epicId) => {
  const epic = getEpic(store, epicId);
  if (epic.status !== 'EXECUTING') return;
  const counts = store.get(
    "SELECT SUM(status = 'MERGED') AS merged, COUNT(*) AS total FROM tasks WHERE epic_id = ?",
    epicId,
  );
  if (counts.merged !== counts.total) return;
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
        .all('SELECT n, title FROM tasks WHERE epic_id = ? ORDER BY n', epicId)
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
      unblockDependents(store, at, task);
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
    setEpic(store, at, epicId, { status: 'INTEGRATED', tip_sha: result.tipSha ?? epic.tip_sha });
    emit(store, at, epic.run_id, 'EPIC', epicId, 'INTEGRATED', { runSha: result.runSha });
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
  if (getRun(store, runId)?.status === 'PAUSED') {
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
      setTask(store, at, id, {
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
      });
      insertJob(store, at, {
        runId: task.run_id,
        epicId: task.epic_id,
        taskId: id,
        kind: 'IMPLEMENT',
        agent: AGENT_FOR.IMPLEMENT,
        priority: task.priority,
        input: implementInput(task),
      });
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
