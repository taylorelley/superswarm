// @ts-check
/**
 * Run one leased job on a node: prepare a worktree, drive the agent, run
 * the deterministic gates, push the result to the job's ref, and return the
 * result the broker's transitions read. Throwing means "this node could not
 * run the job" (an infrastructure failure); every agent outcome, good or
 * bad, is a returned result.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git.js';
import { jobRef } from '../exchange.js';
import { scopeGuard, runCheckTwice } from '../gate.js';
import { runSetup } from '../setup.js';
import { parsePlan } from '../plan.js';
import { checkEpicPlan } from '../run-plan.js';
import { extractBlock, parseDecision } from '../decisions.js';
import {
  implementPrompt,
  fixPrompt,
  finalFixPrompt,
  gateRetryPrompt,
  reviewPrompt,
  finalReviewPrompt,
  planEpicPrompt,
  planProblemsPrompt,
  planRevisePrompt,
  planReviewPrompt,
  adjudicatePrompt,
  architectPrompt,
  decisionRetryPrompt,
  parseStatus,
  parseVerdict,
} from './prompts.js';

const WRITE = new Set(['IMPLEMENT', 'FIX', 'FINAL_FIX']);

/**
 * @typedef {object} JobContext
 * @property {{ run: (req: any) => Promise<any> }} runner
 * @property {ReturnType<typeof import('./workspace.js').createWorkspace>} workspace
 * @property {any} settings the resolved `swarm` settings
 * @property {{ run: <T>(fn: () => Promise<T>) => Promise<T> }} verifySem
 * @property {(agent: string) => string} agentName roster key to the host's agent id
 * @property {string} setupCacheRoot
 */

/** Commit list, stat and diff with wide context, in one file. @param {string} cwd @param {string} base @param {string} head */
export const buildReviewPackage = async (cwd, base, head) => {
  const range = `${base}..${head}`;
  const log = (await git(cwd, ['log', '--oneline', range])).stdout;
  const stat = (await git(cwd, ['diff', '--stat', base, head])).stdout;
  const diff = (await git(cwd, ['diff', '-U10', base, head])).stdout;
  return `# Review package: ${range}\n\n## Commits\n${log}\n## Files changed\n${stat}\n## Diff\n${diff}`;
};

const newUsage = () => ({
  costUsd: 0,
  inputTokens: 0,
  outputTokens: 0,
  model: /** @type {string | null} */ (null),
});
/** @param {ReturnType<typeof newUsage>} usage @param {any} turn */
const addUsage = (usage, turn) => {
  usage.costUsd += turn.costUsd ?? 0;
  usage.inputTokens += turn.inputTokens ?? 0;
  usage.outputTokens += turn.outputTokens ?? 0;
  usage.model = turn.model ?? usage.model;
};

/**
 * A job that fails after its agent ran still spent money: carry the usage on
 * the error so the broker can count it against the budget.
 * @param {unknown} error @param {ReturnType<typeof newUsage>} usage
 */
const withUsage = (error, usage) =>
  Object.assign(error instanceof Error ? error : new Error(String(error)), { usage });

/** @param {AbortSignal | undefined} signal */
const deadlineHit = (signal) => Boolean(signal?.aborted && signal.reason === 'deadline');

/**
 * The checks a write job's commits must pass.
 * @param {JobContext} ctx @param {any} input @param {string} dir @param {string} head
 * @returns {Promise<{ ok: boolean, failures: string }>}
 */
const runGates = async (ctx, input, dir, head) => {
  const scope = await scopeGuard({
    cwd: dir,
    base: input.forkSha,
    head,
    writeGlobs: input.writeGlobs,
    protectedGlobs: [...ctx.settings.protected, ...(input.protectedGlobs ?? [])],
    maxChangedFiles: ctx.settings.maxChangedFiles,
  });
  if (!scope.ok)
    return {
      ok: false,
      failures: `Scope check:\n${scope.violations.map((v) => `- ${v}`).join('\n')}`,
    };
  for (const command of verifyCommands(ctx, input)) {
    const r = await ctx.verifySem.run(() => runCheckTwice(command, { cwd: dir }));
    if (!r.ok) {
      const why = r.timedOut ? 'timed out' : `exited ${r.code}`;
      return { ok: false, failures: `\`${command}\` ${why}:\n\n${r.output}` };
    }
  }
  return { ok: true, failures: '' };
};

/** @param {JobContext} ctx @param {any} input */
const verifyCommands = (ctx, input) => [
  ...new Set([input.verify, input.epicVerify, ctx.settings.verify].filter(Boolean)),
];

/**
 * IMPLEMENT, FIX and FINAL_FIX. The worktree is keyed by the task (or epic),
 * so a resumed session finds its directory again.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runWriteJob = async (job, ctx, signal) => {
  const input = job.input;
  const key = job.taskId ? `task-${job.taskId}` : `epic-${job.epicId}`;
  const { dir, scratch } = await ctx.workspace.prepare(key, input.startSha);
  const usage = newUsage();
  /** @type {string | null} */
  let sessionID = input.resumeSession ?? null;
  const briefPath = path.join(scratch, 'brief.md');
  const findingsPath = path.join(scratch, 'findings.md');
  const reportPath = path.join(scratch, 'report.md');
  fs.writeFileSync(briefPath, input.brief ?? `# ${input.title}\n`);
  if (input.findings) fs.writeFileSync(findingsPath, input.findings);
  fs.rmSync(reportPath, { force: true });

  /** @param {string} prompt */
  const turn = async (prompt) => {
    const r = await ctx.runner.run({
      agent: ctx.agentName(job.agent),
      directory: dir,
      prompt,
      sessionID,
      title: `superswarm ${job.kind.toLowerCase()} ${input.n ?? ''} ${input.title}`
        .replace(/\s+/g, ' ')
        .trim(),
      signal,
    });
    sessionID = r.sessionID;
    addUsage(usage, r);
    if (r.outcome === 'failed')
      throw new Error('the agent session failed (provider or tool error)');
    return r;
  };
  const report = (/** @type {string} */ fallback) =>
    fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : fallback;

  /** Push whatever the agent committed, so a later round can build on it. */
  const finish = async (/** @type {Record<string, unknown>} */ fields) => {
    const head = await ctx.workspace.head(dir);
    /** @type {string | null} */
    let ref = null;
    if (head !== input.startSha) {
      ref = jobRef(job.runId, job.id, job.epoch);
      await ctx.workspace.push(dir, ref, { signal });
    }
    return { sessionID, headSha: ref ? head : null, ref, usage, ...fields };
  };

  try {
    const setup = await runSetup({
      dir,
      setup: ctx.settings.setup,
      setupCache: ctx.settings.setupCache,
      keyFiles: ctx.settings.setupKeyFiles,
      cacheRoot: ctx.setupCacheRoot,
    });
    if (!setup.ok) throw new Error(`setup failed: ${setup.output ?? ''}`.slice(0, 2000));

    const verify = verifyCommands(ctx, input);
    let prompt;
    if (job.kind === 'IMPLEMENT') {
      prompt = implementPrompt({
        n: input.n,
        title: input.title,
        briefPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        verify,
      });
    } else if (job.kind === 'FIX') {
      prompt = fixPrompt({
        n: input.n,
        title: input.title,
        briefPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        findings: input.findings,
        round: input.round,
        fresh: !sessionID,
        verify,
      });
    } else {
      prompt = finalFixPrompt({
        title: input.title,
        findingsPath,
        writeGlobs: input.writeGlobs,
        reportPath,
        verify,
      });
    }

    let reply = await turn(prompt);
    for (let attempt = 0; ; attempt += 1) {
      const status = parseStatus(report(reply.text));
      if (status === 'BLOCKED' || status === 'NEEDS_CONTEXT') {
        return await finish({ outcome: 'blocked', report: report(reply.text) });
      }
      const head = await ctx.workspace.head(dir);
      if (head === input.startSha && job.kind !== 'FIX') {
        return await finish({
          outcome: 'no_commits',
          report: report(reply.text),
          findings: 'The job ended without a commit. Commit the work for this task.',
        });
      }
      const gates = await runGates(ctx, input, dir, head);
      if (gates.ok) return await finish({ outcome: 'done', report: report(reply.text) });
      if (attempt >= ctx.settings.gateRetries) {
        return await finish({
          outcome: 'gate_failed',
          report: report(reply.text),
          findings: gates.failures,
        });
      }
      reply = await turn(
        gateRetryPrompt({
          failures: gates.failures,
          attempt: attempt + 1,
          max: ctx.settings.gateRetries,
        }),
      );
    }
  } catch (error) {
    if (deadlineHit(signal)) {
      return await finish({ outcome: 'timeout', report: report('') }).catch(() => ({
        outcome: 'timeout',
        sessionID,
        headSha: null,
        ref: null,
        usage,
      }));
    }
    throw withUsage(error, usage);
  } finally {
    await ctx.workspace.remove(key).catch(() => {});
  }
};

/**
 * REVIEW, RE_REVIEW and FINAL_REVIEW: read-only.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runReviewJob = async (job, ctx, signal) => {
  const input = job.input;
  const { dir, scratch } = await ctx.workspace.prepare(job.id, input.head);
  try {
    const diffBase = input.fixBase ?? input.base;
    const diffPath = path.join(scratch, 'review.diff');
    fs.writeFileSync(diffPath, await buildReviewPackage(dir, diffBase, input.head));
    /** @param {string} name @param {string | null | undefined} text */
    const file = (name, text) => {
      if (!text) return null;
      const p = path.join(scratch, name);
      fs.writeFileSync(p, text);
      return p;
    };
    const reportPath = file('report.md', input.report);
    const findingsPath = file('findings.md', input.findings);
    const prompt =
      job.kind === 'FINAL_REVIEW'
        ? finalReviewPrompt({
            title: input.title,
            diffPath,
            findingsPath,
            reportPath,
            tasks: input.tasks ?? [],
          })
        : reviewPrompt({
            n: input.n,
            title: input.title,
            briefPath: /** @type {string} */ (
              file('brief.md', input.brief ?? `# ${input.title}\n`)
            ),
            diffPath,
            reportPath,
            findingsPath,
          });
    const r = await ctx.runner.run({
      agent: ctx.agentName(job.agent),
      directory: dir,
      prompt,
      title: `superswarm ${job.kind.toLowerCase()} ${input.n ?? ''} ${input.title}`
        .replace(/\s+/g, ' ')
        .trim(),
      signal,
    });
    const usage = newUsage();
    addUsage(usage, r);
    if (r.outcome === 'failed')
      throw withUsage(new Error('the reviewer session failed (provider or tool error)'), usage);
    const verdict = parseVerdict(r.text);
    if (verdict === 'unclear')
      throw withUsage(new Error('the reviewer ended without a SWARM-VERDICT line'), usage);
    return {
      outcome: verdict,
      findings: verdict === 'changes' ? r.text : null,
      sessionID: r.sessionID,
      usage,
    };
  } finally {
    await ctx.workspace.remove(job.id).catch(() => {});
  }
};

/**
 * A read-only agent session for the judgment jobs: one worktree at
 * `input.startSha`, any number of turns, usage added up.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const judgmentSession = async (job, ctx, signal) => {
  const { dir, scratch } = await ctx.workspace.prepare(job.id, job.input.startSha);
  const usage = newUsage();
  /** @param {string} name @param {string} text */
  const file = (name, text) => {
    const p = path.join(scratch, name);
    fs.writeFileSync(p, text);
    return p;
  };
  /** @param {string} agent @param {string} prompt @param {string | null} sessionID */
  const ask = async (agent, prompt, sessionID = null) => {
    const r = await ctx.runner.run({
      agent: ctx.agentName(agent),
      directory: dir,
      prompt,
      sessionID,
      title:
        `superswarm ${job.kind.toLowerCase().replace('_', ' ')} ${job.input.slug ?? job.input.epic?.slug ?? ''}`
          .replace(/\s+/g, ' ')
          .trim(),
      signal,
    });
    addUsage(usage, r);
    if (r.outcome === 'failed')
      throw new Error(`the ${agent} session failed (provider or tool error)`);
    return r;
  };
  return { dir, usage, file, ask, done: () => ctx.workspace.remove(job.id).catch(() => {}) };
};

/** @param {string[]} globs */
const bullets = (globs) => (globs.length ? globs.map((g) => `- \`${g}\``).join('\n') : '- (none)');

/** The epic as the lead and the plan reviewer read it. @param {any} input */
const epicMarkdown = (input) =>
  [
    `# Epic ${input.slug}: ${input.title}`,
    '',
    '## Goal',
    '',
    input.goal || '(the run plan gives no more than the title)',
    '',
    '## Paths this epic may write',
    '',
    bullets(input.writeGlobs),
    '',
    '## Contracts (read-only; build against them)',
    '',
    bullets(input.contracts),
    '',
    input.verify ? `## Epic check\n\n\`${input.verify}\` must pass on every merged tree.\n` : '',
    '## The rest of the run',
    '',
    `The run plan: \`${input.runPlan}\` (in this worktree).`,
    '',
    ...(input.others ?? []).map(
      (/** @type {any} */ e) =>
        `- ${e.slug}: ${e.title} (${e.status}) — writes ${e.writeGlobs.join(', ')}`,
    ),
  ].join('\n');

/** Why `text` is not an acceptable task plan for this epic. @param {string} text @param {any} input */
const planProblems = (text, input) => {
  try {
    return checkEpicPlan(parsePlan(text), {
      writeGlobs: input.writeGlobs,
      contracts: input.contracts,
    });
  } catch (error) {
    return [/** @type {Error} */ (error).message];
  }
};

/**
 * PLAN_EPIC: the lead writes the epic's task plan, superswarm checks it
 * parses and stays inside the epic, and plan-reviewer reviews it; up to
 * `planRounds` review rounds, resuming the lead's session each time.
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runPlanEpicJob = async (job, ctx, signal) => {
  const input = job.input;
  const session = await judgmentSession(job, ctx, signal);
  try {
    const epicPath = session.file('epic.md', epicMarkdown(input));
    const rounds = Math.max(1, ctx.settings.planRounds ?? 3);
    let reply = await session.ask(
      job.agent,
      planEpicPrompt({
        epicPath,
        slug: input.slug,
        writeGlobs: input.writeGlobs,
        contracts: input.contracts,
      }),
    );
    const lead = reply.sessionID;
    let repairs = 0;
    for (let round = 1; ;) {
      const text = extractBlock(reply.text, 'SWARM-PLAN');
      const problems =
        text === null
          ? ['the reply has no <<<SWARM-PLAN … SWARM-PLAN>>> block']
          : planProblems(text, input);
      if (problems.length) {
        if (repairs >= ctx.settings.gateRetries) {
          return {
            outcome: 'rejected',
            rounds: round,
            findings: `The lead's plan stayed invalid:\n${problems.map((p) => `- ${p}`).join('\n')}`,
            planText: text,
            sessionID: lead,
            usage: session.usage,
          };
        }
        repairs += 1;
        reply = await session.ask(job.agent, planProblemsPrompt({ problems }), lead);
        continue;
      }
      const planPath = session.file('plan.md', /** @type {string} */ (text));
      const review = await session.ask(
        input.reviewAgent ?? 'plan-reviewer',
        planReviewPrompt({ planPath, epicPath }),
      );
      const verdict = parseVerdict(review.text);
      if (verdict === 'unclear')
        throw new Error('the plan reviewer ended without a SWARM-VERDICT line');
      if (verdict === 'approve') {
        return {
          outcome: 'approved',
          planText: text,
          rounds: round,
          sessionID: lead,
          usage: session.usage,
        };
      }
      if (round >= rounds) {
        return {
          outcome: 'rejected',
          rounds: round,
          findings: review.text,
          planText: text,
          sessionID: lead,
          usage: session.usage,
        };
      }
      round += 1;
      reply = await session.ask(job.agent, planRevisePrompt({ findings: review.text }), lead);
    }
  } catch (error) {
    throw withUsage(error, session.usage);
  } finally {
    await session.done();
  }
};

/** The escalation packet as the lead reads it. @param {any} p */
const packetMarkdown = (p) =>
  [
    `# Escalation: task ${p.n} of epic ${p.epic.slug}: ${p.title}`,
    '',
    `**Why it stopped:** ${p.reason}`,
    `**Fix rounds used:** ${p.fixRound}. **Earlier rulings on it:** ${p.rulings.length}.`,
    p.headSha ? `**Its last commits:** ${p.headSha} (fetch it to look)` : '**It has no commits.**',
    '',
    '## The task brief',
    '',
    p.brief,
    '',
    '## Files it may change',
    '',
    bullets(p.writeGlobs),
    p.verify ? `\nIts check: \`${p.verify}\`` : '',
    '',
    '## The last findings',
    '',
    p.findings || '(none)',
    '',
    "## The implementer's last report",
    '',
    p.report || '(none)',
    '',
    `## The epic: ${p.epic.title}`,
    '',
    p.epic.goal || '',
    '',
    'Paths the epic may write:',
    bullets(p.epic.writeGlobs),
    '',
    'Contracts (read-only):',
    bullets(p.contracts),
    '',
    '## The other tasks of the epic',
    '',
    ...p.siblings.map(
      (/** @type {any} */ t) => `- ${t.n}. ${t.title} — ${t.status} — ${t.files.join(', ')}`,
    ),
    '',
    '## Earlier rulings on this task',
    '',
    ...(p.rulings.length
      ? p.rulings.map((/** @type {any} */ r) => `- ${r.decision}: ${r.ruling}`)
      : ['(none)']),
  ].join('\n');

/** The contract change request as the architect reads it. @param {any} input @param {string} dir */
const requestMarkdown = (input, dir) =>
  [
    `# Contract change request from epic ${input.epic.slug} (task ${input.task.n}: ${input.task.title})`,
    '',
    '## The request',
    '',
    input.request,
    '',
    `**The lead's ruling:** ${input.leadRuling}`,
    '',
    `The run plan: \`${input.runPlan}\` (in this worktree).`,
    '',
    '## The current contracts',
    '',
    ...input.contracts.flatMap((/** @type {string} */ c) => {
      const p = path.join(dir, c);
      const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '(missing)';
      return [`### \`${c}\``, '', '```', text.trimEnd(), '```', ''];
    }),
  ].join('\n');

/**
 * ADJUDICATE and ARCHITECT_DECISION: one read-only session that ends in a
 * decision block. One retry in the same session if the block is unreadable;
 * after that the job still ends as decided, with no decision, and the broker
 * hands the task to a human (an agent's bad answer is not an infra failure).
 * @param {any} job @param {JobContext} ctx @param {AbortSignal} [signal]
 */
const runDecisionJob = async (job, ctx, signal) => {
  const who = job.kind === 'ADJUDICATE' ? 'lead' : 'architect';
  const session = await judgmentSession(job, ctx, signal);
  try {
    let prompt;
    if (who === 'lead') {
      const packetPath = session.file('packet.md', packetMarkdown(job.input));
      const jsonPath = session.file('packet.json', JSON.stringify(job.input, null, 2));
      prompt = adjudicatePrompt({ packetPath, jsonPath });
    } else {
      prompt = architectPrompt({
        requestPath: session.file('request.md', requestMarkdown(job.input, session.dir)),
      });
    }
    let reply = await session.ask(job.agent, prompt);
    let parsed = parseDecision(reply.text, who);
    if (!parsed.ok) {
      reply = await session.ask(
        job.agent,
        decisionRetryPrompt({ problems: parsed.problems }),
        reply.sessionID,
      );
      parsed = parseDecision(reply.text, who);
    }
    if (!parsed.ok) {
      return {
        outcome: 'decided',
        decision: null,
        problems: [`no valid decision after a retry: ${parsed.problems[0]}`],
        sessionID: reply.sessionID,
        usage: session.usage,
      };
    }
    return {
      outcome: 'decided',
      decision: parsed.decision,
      sessionID: reply.sessionID,
      usage: session.usage,
    };
  } catch (error) {
    throw withUsage(error, session.usage);
  } finally {
    await session.done();
  }
};

/**
 * Run a leased job.
 * @param {any} job a LeasedJob from the scheduler
 * @param {JobContext} ctx
 * @param {AbortSignal} [signal] aborted with reason 'deadline', 'lost' or 'stopped'
 */
export const runJob = (job, ctx, signal) => {
  if (WRITE.has(job.kind)) return runWriteJob(job, ctx, signal);
  if (job.kind === 'PLAN_EPIC') return runPlanEpicJob(job, ctx, signal);
  if (job.kind === 'ADJUDICATE' || job.kind === 'ARCHITECT_DECISION')
    return runDecisionJob(job, ctx, signal);
  return runReviewJob(job, ctx, signal);
};
