// @ts-check
/**
 * The prompts a node sends to worker agents, and the parsers for what they
 * answer. The roster agents (implementer, task-reviewer, ...) bring their
 * own system prompts; these add the swarm's contract: where the brief is,
 * what to commit, and the one line the node parses.
 */

const HEADLESS =
  'You run headless inside superswarm. No one can answer a question: if you cannot ' +
  'go on, report BLOCKED or NEEDS_CONTEXT with what is missing.';

/** @param {string[]} globs */
const globList = (globs) => globs.map((g) => `- ${g}`).join('\n');

/** @param {string} reportPath */
const reportContract = (reportPath) =>
  [
    `Write your full report to ${reportPath}. Its first line is exactly one of:`,
    '**Status:** DONE',
    '**Status:** DONE_WITH_CONCERNS',
    '**Status:** BLOCKED',
    '**Status:** NEEDS_CONTEXT',
    'Then reply with that status line and a one-line summary.',
  ].join('\n');

const commitRules = (/** @type {string[]} */ writeGlobs) =>
  [
    'You are on a detached HEAD in a worktree made for this job. Commit your work',
    '(as many commits as you like, no merge commits). Do not push, switch branches or',
    'rewrite commits that were there when you started.',
    '',
    'You may change only files matching:',
    globList(writeGlobs),
    'A check rejects any other change.',
  ].join('\n');

/** @param {{ n: number, title: string, briefPath: string, writeGlobs: string[], reportPath: string, verify: string[] }} o */
export const implementPrompt = ({ n, title, briefPath, writeGlobs, reportPath, verify }) =>
  [
    `Implement task ${n}: ${title}.`,
    '',
    `Read your task brief first: ${briefPath}`,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ n: number, title: string, briefPath: string, writeGlobs: string[], reportPath: string, findings: string, round: number, fresh: boolean, verify: string[] }} o */
export const fixPrompt = ({
  n,
  title,
  briefPath,
  writeGlobs,
  reportPath,
  findings,
  round,
  fresh,
  verify,
}) =>
  [
    `Fix round ${round} for task ${n}: ${title}.`,
    '',
    fresh
      ? `You are new to this task. Read the task brief: ${briefPath}. The commits since the task's fork are an earlier attempt; build on them.`
      : 'Your earlier work on this task is already committed in this worktree.',
    '',
    'Fix these findings:',
    '',
    findings,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ title: string, findingsPath: string, writeGlobs: string[], reportPath: string, verify: string[] }} o */
export const finalFixPrompt = ({ title, findingsPath, writeGlobs, reportPath, verify }) =>
  [
    `Every task of "${title}" is merged, and the final review found problems.`,
    `Read the findings: ${findingsPath}. Fix each one, and note any you disagree with.`,
    '',
    commitRules(writeGlobs),
    '',
    verify.length
      ? `When you finish, these must pass:\n${verify.map((v) => `- \`${v}\``).join('\n')}`
      : '',
    '',
    HEADLESS,
    '',
    reportContract(reportPath),
  ].join('\n');

/** @param {{ failures: string, attempt: number, max: number }} o */
export const gateRetryPrompt = ({ failures, attempt, max }) =>
  [
    `superswarm's checks failed on your commits (retry ${attempt} of ${max}):`,
    '',
    failures,
    '',
    'Fix this with new commits, update your report, and reply with your status line again.',
  ].join('\n');

const VERDICT_RULE = [
  'End your reply with exactly one line:',
  'SWARM-VERDICT: approve',
  'or',
  'SWARM-VERDICT: changes',
  'Use "changes" for any Critical or Important finding.',
].join('\n');

/** @param {{ n: number, title: string, briefPath: string, diffPath: string, reportPath: string | null, findingsPath: string | null }} o */
export const reviewPrompt = ({ n, title, briefPath, diffPath, reportPath, findingsPath }) =>
  [
    findingsPath ? `Re-review the fixes for task ${n}: ${title}.` : `Review task ${n}: ${title}.`,
    '',
    `The task brief: ${briefPath}`,
    `The review package (commits, stat and diff): ${diffPath}`,
    reportPath ? `The implementer's report: ${reportPath}` : 'The implementer wrote no report.',
    findingsPath ? `The findings the fixes answer: ${findingsPath}` : '',
    '',
    'The worktree is checked out at the task head. Do not change or commit anything.',
    '',
    VERDICT_RULE,
  ].join('\n');

/** @param {{ title: string, diffPath: string, findingsPath: string | null, reportPath: string | null, tasks: string[] }} o */
export const finalReviewPrompt = ({ title, diffPath, findingsPath, reportPath, tasks }) =>
  [
    findingsPath
      ? `Re-review the final fix for "${title}".`
      : `Final review of "${title}": every task is merged. Review the whole change for integration problems, gaps against the plan and cross-task inconsistencies.`,
    '',
    tasks.length ? `Tasks:\n${tasks.map((t) => `- ${t}`).join('\n')}` : '',
    `The review package: ${diffPath}`,
    findingsPath ? `The findings the fix answers: ${findingsPath}` : '',
    reportPath ? `The fixer's report: ${reportPath}` : '',
    '',
    'The worktree is checked out at the head under review. Do not change or commit anything.',
    '',
    VERDICT_RULE,
  ].join('\n');

/** The last `**Status:**` line. @param {string} text */
export const parseStatus = (text) => {
  const all = [
    ...String(text).matchAll(
      /\*\*Status:\*\*\s*(DONE_WITH_CONCERNS|DONE|BLOCKED|NEEDS_CONTEXT)\b/g,
    ),
  ];
  return all.length
    ? /** @type {'DONE' | 'DONE_WITH_CONCERNS' | 'BLOCKED' | 'NEEDS_CONTEXT'} */ (all.at(-1)?.[1])
    : 'unclear';
};

/** The last `SWARM-VERDICT:` line. @param {string} text */
export const parseVerdict = (text) => {
  const all = [...String(text).matchAll(/^\s*SWARM-VERDICT:\s*(approve|changes)\b/gim)];
  return all.length
    ? /** @type {'approve' | 'changes'} */ (all.at(-1)?.[1].toLowerCase())
    : 'unclear';
};

const JUDGMENT =
  'You run headless inside superswarm and cannot edit files or ask anyone. Read what you ' +
  'need in the worktree (it is checked out for you), think, and answer in the format below.';

/** @param {{ epicPath: string, slug: string, writeGlobs: string[], contracts: string[] }} o */
export const planEpicPrompt = ({ epicPath, slug, writeGlobs, contracts }) =>
  [
    `You are the lead for epic ${slug}. Write its implementation plan.`,
    '',
    `The epic, its goal and the rest of the run: ${epicPath}`,
    '',
    'Follow superagent:writing-plans: bite-sized tasks, each with a `**Files:**` list of',
    '`- Create:`/`- Modify:`/`- Test:` lines, a `**Verify:**` command where one fits, and a',
    '`## Task Order & Dependencies` table. Tasks that can run at the same time must not share files.',
    '',
    'Every file a task names must match one of the epic paths:',
    globList(writeGlobs),
    contracts.length
      ? `These contracts are fixed. Build against them; no task may change them:\n${globList(contracts)}`
      : '',
    '',
    JUDGMENT,
    '',
    'Reply with the whole plan between these two lines, and nothing after the closing one:',
    '<<<SWARM-PLAN',
    'SWARM-PLAN>>>',
  ].join('\n');

/** @param {{ problems: string[] }} o */
export const planProblemsPrompt = ({ problems }) =>
  [
    'superswarm could not accept that plan:',
    '',
    problems.map((p) => `- ${p}`).join('\n'),
    '',
    'Reply with the corrected whole plan between <<<SWARM-PLAN and SWARM-PLAN>>> lines.',
  ].join('\n');

/** @param {{ findings: string }} o */
export const planRevisePrompt = ({ findings }) =>
  [
    'The plan reviewer asked for changes:',
    '',
    findings,
    '',
    'Revise the plan. Reply with the whole plan between <<<SWARM-PLAN and SWARM-PLAN>>> lines.',
  ].join('\n');

/** @param {{ planPath: string, epicPath: string }} o */
export const planReviewPrompt = ({ planPath, epicPath }) =>
  [
    `Review the implementation plan at ${planPath} for the epic described in ${epicPath}.`,
    '',
    'Check that it delivers the epic goal, that every task is small and testable, that tasks which',
    'can run in parallel do not share files, and that it builds on the contracts instead of changing them.',
    'The worktree holds the code the plan starts from. Do not change anything.',
    '',
    VERDICT_RULE,
  ].join('\n');

const DECISION_FORMAT = [
  'End your reply with exactly one decision block, JSON between these two lines:',
  '<<<SWARM-DECISION',
  'SWARM-DECISION>>>',
].join('\n');

/** @param {{ packetPath: string, jsonPath: string }} o */
export const adjudicatePrompt = ({ packetPath, jsonPath }) =>
  [
    'You are the lead. A task in your epic could not finish and needs your ruling before a human sees it.',
    '',
    `The escalation packet: ${packetPath} (the same as JSON: ${jsonPath})`,
    '',
    'Decide one of:',
    '- `{"decision": "revise_task", "brief": "<the full new brief>", "files": [optional new paths], "verify": optional, "ruling": "<why>"}`',
    '  when the task was unclear or wrong.',
    '- `{"decision": "split_task", "tasks": [{"title", "brief", "files": [...], "verify"?}, ...], "ruling": "<why>"}`',
    '  when it was too big: 2 to 8 tasks, run in order.',
    '- `{"decision": "accept", "ruling": "<what> — <why> — <cost if wrong>"}` when the work is good enough',
    '  as it is (only if it has commits).',
    '- `{"decision": "contract_change", "request": "<what must change and why>", "ruling": "<why>"}`',
    '  when a contract is wrong; the architect decides.',
    '- `{"decision": "abort_epic", "reason": "<why>"}` when the epic cannot work as planned; a human decides next.',
    '',
    'Paths stay inside the epic and off the contracts. Every decision is recorded as a ruling.',
    '',
    JUDGMENT,
    '',
    DECISION_FORMAT,
  ].join('\n');

/** @param {{ requestPath: string }} o */
export const architectPrompt = ({ requestPath }) =>
  [
    'You are the architect of this run. A lead asks to change a contract the epics build against.',
    '',
    `The request, the lead's ruling and the current contracts: ${requestPath}`,
    '',
    'Approve only a change that keeps every epic working (prefer additive changes), as',
    '`{"decision": "approve", "files": [{"path": "<contract path>", "content": "<the whole new file>"}], "ruling": "<why>"}`.',
    'Otherwise `{"decision": "reject", "ruling": "<why, and how the lead should work within the contract>"}`.',
    'Only existing contract files may change.',
    '',
    JUDGMENT,
    '',
    DECISION_FORMAT,
  ].join('\n');

/** @param {{ problems: string[] }} o */
export const decisionRetryPrompt = ({ problems }) =>
  [
    'superswarm could not read your decision:',
    '',
    problems.map((p) => `- ${p}`).join('\n'),
    '',
    'Reply again ending with one valid <<<SWARM-DECISION … SWARM-DECISION>>> block.',
  ].join('\n');
