// @ts-check
/**
 * What the lead and the architect answer, and how a node reads it. Both
 * reply in prose and end with one block:
 *
 *     <<<SWARM-DECISION
 *     { "decision": "revise_task", ... }
 *     SWARM-DECISION>>>
 *
 * The lead also writes epic task plans between `<<<SWARM-PLAN` and
 * `SWARM-PLAN>>>`. Pure: text in, data out. The broker validates again
 * before acting, so a node on a different version cannot slip a bad
 * decision past it.
 */

/**
 * @typedef {{ title: string, brief: string, files: string[], verify?: string | null }} SplitTask
 * @typedef {{ decision: 'revise_task', brief: string, files?: string[], verify?: string | null, ruling: string }
 *   | { decision: 'split_task', tasks: SplitTask[], ruling: string }
 *   | { decision: 'accept', ruling: string }
 *   | { decision: 'contract_change', request: string, ruling: string }
 *   | { decision: 'abort_epic', reason: string }} LeadDecision
 * @typedef {{ decision: 'approve', files: { path: string, content: string }[], ruling: string }
 *   | { decision: 'reject', ruling: string }} ArchitectDecision
 */

export const LEAD_DECISIONS = [
  'revise_task',
  'split_task',
  'accept',
  'contract_change',
  'abort_epic',
];
export const ARCHITECT_DECISIONS = ['approve', 'reject'];
export const MAX_SPLIT = 8;

/** The text of the last `<<<NAME` … `NAME>>>` block, or null. @param {string} text @param {string} name */
export const extractBlock = (text, name) => {
  const lines = String(text ?? '').split('\n');
  /** @type {string | null} */
  let found = null;
  /** @type {string[] | null} */
  let current = null;
  for (const line of lines) {
    if (current === null && line.trim() === `<<<${name}`) current = [];
    else if (current !== null && line.trim() === `${name}>>>`) {
      found = current.join('\n');
      current = null;
    } else current?.push(line);
  }
  return found;
};

const isText = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim().length > 0;
const isVerify = (/** @type {unknown} */ v) =>
  v === undefined || v === null || typeof v === 'string';
const isPathList = (/** @type {unknown} */ v) =>
  Array.isArray(v) && v.length > 0 && v.every((p) => isText(p) && !/^\/|(^|\/)\.\.(\/|$)/.test(p));

/** `<what> — <why> — <cost if wrong>`: the spec's shape for accepting a known gap. */
export const isThreePartRuling = (/** @type {unknown} */ ruling) =>
  isText(ruling) &&
  String(ruling)
    .split(/\s+[—–]\s+|\s+-{1,2}\s+/)
    .filter((part) => part.trim()).length >= 3;

/**
 * Check a lead decision's shape. Returns the problems; empty means valid.
 * @param {any} d
 * @returns {string[]}
 */
export const leadDecisionProblems = (d) => {
  if (!d || typeof d !== 'object') return ['the decision is not a JSON object'];
  if (!LEAD_DECISIONS.includes(d.decision)) {
    return [`"decision" must be one of ${LEAD_DECISIONS.join(', ')}`];
  }
  /** @type {string[]} */
  const problems = [];
  if (d.decision !== 'abort_epic' && !isText(d.ruling)) problems.push('"ruling" is required');
  switch (d.decision) {
    case 'revise_task':
      if (!isText(d.brief)) problems.push('"brief" is required: the full new task brief');
      if (d.files !== undefined && !isPathList(d.files))
        problems.push('"files" must be a non-empty list of relative paths');
      if (!isVerify(d.verify)) problems.push('"verify" must be a string or null');
      break;
    case 'split_task':
      if (!Array.isArray(d.tasks) || d.tasks.length < 2 || d.tasks.length > MAX_SPLIT) {
        problems.push(`"tasks" must list 2 to ${MAX_SPLIT} tasks`);
        break;
      }
      d.tasks.forEach((/** @type {any} */ t, /** @type {number} */ i) => {
        if (!isText(t?.title)) problems.push(`tasks[${i}].title is required`);
        if (!isText(t?.brief)) problems.push(`tasks[${i}].brief is required`);
        if (!isPathList(t?.files))
          problems.push(`tasks[${i}].files must be a non-empty list of relative paths`);
        if (!isVerify(t?.verify)) problems.push(`tasks[${i}].verify must be a string or null`);
      });
      break;
    case 'accept':
      if (isText(d.ruling) && !isThreePartRuling(d.ruling))
        problems.push('an accept "ruling" reads "<what> — <why> — <cost if wrong>"');
      break;
    case 'contract_change':
      if (!isText(d.request)) problems.push('"request" is required: what must change and why');
      break;
    case 'abort_epic':
      if (!isText(d.reason)) problems.push('"reason" is required');
      break;
  }
  return problems;
};

/** @param {any} d @returns {string[]} */
export const architectDecisionProblems = (d) => {
  if (!d || typeof d !== 'object') return ['the decision is not a JSON object'];
  if (!ARCHITECT_DECISIONS.includes(d.decision)) {
    return [`"decision" must be one of ${ARCHITECT_DECISIONS.join(', ')}`];
  }
  /** @type {string[]} */
  const problems = [];
  if (!isText(d.ruling)) problems.push('"ruling" is required');
  if (d.decision === 'approve') {
    if (!Array.isArray(d.files) || !d.files.length) {
      problems.push('"files" must list each changed contract as { "path", "content" }');
    } else {
      d.files.forEach((/** @type {any} */ f, /** @type {number} */ i) => {
        if (!isPathList([f?.path])) problems.push(`files[${i}].path must be a relative path`);
        if (typeof f?.content !== 'string') problems.push(`files[${i}].content must be a string`);
      });
    }
  }
  return problems;
};

/**
 * Read the decision block out of an agent's reply.
 * @param {string} text
 * @param {'lead' | 'architect'} who
 * @returns {{ ok: true, decision: any } | { ok: false, problems: string[] }}
 */
export const parseDecision = (text, who) => {
  const block = extractBlock(text, 'SWARM-DECISION');
  if (block === null) {
    return { ok: false, problems: ['no <<<SWARM-DECISION … SWARM-DECISION>>> block'] };
  }
  let decision;
  try {
    decision = JSON.parse(block);
  } catch (error) {
    return {
      ok: false,
      problems: [`the block is not JSON: ${/** @type {Error} */ (error).message}`],
    };
  }
  const problems =
    who === 'lead' ? leadDecisionProblems(decision) : architectDecisionProblems(decision);
  return problems.length ? { ok: false, problems } : { ok: true, decision };
};
