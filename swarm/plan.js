// @ts-check
/**
 * Read a superagent implementation plan (skills/writing-plans) into the
 * tasks a swarm run schedules. Pure: text in, data out.
 */

/**
 * @typedef {{ n: number, title: string, brief: string, writeGlobs: string[], readGlobs: string[], verify: string | null, deps: number[] }} PlanTask
 * @typedef {{ title: string, tasks: PlanTask[] }} Plan
 */

export class PlanError extends Error {}

const FENCE = /^```/;
const TASK_HEADING = /^#+[ \t]+Task[ \t]+(\d+)\b[ \t]*[:.\-—]?[ \t]*(.*)$/;
const ANY_HEADING = /^#+\s/;
const DEPS_HEADING = /^#+\s+Task Order & Dependencies\s*$/;
const FILE_LINE = /^\s*[-*]\s*(?:Create|Modify|Test|Delete):\s*`([^`]+)`/;
const VERIFY_LINE = /^\*\*Verify:\*\*\s*`([^`]+)`/;

/**
 * @param {string} text
 * @returns {Plan}
 */
export const parsePlan = (text) => {
  const lines = text.split('\n');
  const titleLine = lines.find((line) => /^#\s+/.test(line));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : 'Untitled plan';

  /** @type {{ n: number, title: string, lines: string[], files: string[], verify: string | null }[]} */
  const sections = [];
  /** @type {Map<number, number[]>} */
  const deps = new Map();
  let inFence = false;
  let inDeps = false;
  /** @type {(typeof sections)[number] | null} */
  let current = null;

  for (const line of lines) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      current?.lines.push(line);
      continue;
    }
    if (!inFence) {
      const heading = line.match(TASK_HEADING);
      if (heading) {
        current = {
          n: Number(heading[1]),
          title: heading[2].trim(),
          lines: [],
          files: [],
          verify: null,
        };
        sections.push(current);
        inDeps = false;
      } else if (DEPS_HEADING.test(line)) {
        inDeps = true;
        current = null;
        continue;
      } else if (ANY_HEADING.test(line) && !current) {
        inDeps = false;
      }
      if (inDeps && line.trim().startsWith('|')) readDepsRow(line, deps);
      if (current) {
        const file = line.match(FILE_LINE);
        if (file) current.files.push(file[1].replace(/:\d+(?:-\d+)?$/, ''));
        const verify = line.match(VERIFY_LINE);
        if (verify) current.verify = verify[1];
      }
    }
    current?.lines.push(line);
  }

  if (!sections.length) throw new PlanError('no "### Task N" headings found');
  const seen = new Set();
  for (const s of sections) {
    if (seen.has(s.n)) throw new PlanError(`Task ${s.n} appears more than once`);
    seen.add(s.n);
    if (!s.files.length) {
      throw new PlanError(
        `Task ${s.n} has no Files: entries; swarm tasks need them to lock and scope-check writes`,
      );
    }
  }

  /** @type {PlanTask[]} */
  const tasks = sections
    .map((s) => ({
      n: s.n,
      title: s.title,
      brief: trimTrailingBlank(s.lines).join('\n'),
      writeGlobs: [...new Set(s.files)],
      readGlobs: [],
      verify: s.verify,
      deps: deps.get(s.n) ?? [],
    }))
    .sort((a, b) => a.n - b.n);

  for (const t of tasks) {
    for (const d of t.deps) {
      if (d === t.n) throw new PlanError(`Task ${t.n} depends on itself`);
      if (!seen.has(d)) throw new PlanError(`Task ${t.n} depends on unknown task ${d}`);
    }
  }
  assertAcyclic(tasks);
  return { title, tasks };
};

/**
 * @param {string} line
 * @param {Map<number, number[]>} deps
 */
const readDepsRow = (line, deps) => {
  const cells = line
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (cells.length < 3) return;
  const task = cells[0].match(/^(\d+)/);
  if (!task) return;
  const numbers = cells[2].match(/\d+/g) ?? [];
  deps.set(Number(task[1]), [...new Set(numbers.map(Number))]);
};

/** @param {string[]} lines */
const trimTrailingBlank = (lines) => {
  let end = lines.length;
  while (end > 0 && /^\s*(---)?\s*$/.test(lines[end - 1])) end -= 1;
  return lines.slice(0, end);
};

/** @param {PlanTask[]} tasks */
const assertAcyclic = (tasks) => {
  const byN = new Map(tasks.map((t) => [t.n, t]));
  const state = new Map();
  const visit = (/** @type {number} */ n, /** @type {number[]} */ trail) => {
    if (state.get(n) === 'done') return;
    if (state.get(n) === 'active') {
      throw new PlanError(`dependency cycle: ${[...trail, n].join(' → ')}`);
    }
    state.set(n, 'active');
    for (const d of byN.get(n)?.deps ?? []) visit(d, [...trail, n]);
    state.set(n, 'done');
  };
  for (const t of tasks) visit(t.n, []);
};

/**
 * Longest chain from each task to the end of the plan, itself included.
 * The scheduler leases longer chains first.
 * @param {Pick<PlanTask, 'n' | 'deps'>[]} tasks
 * @returns {Map<number, number>}
 */
export const criticalPathLengths = (tasks) => {
  /** @type {Map<number, number[]>} */
  const dependents = new Map(tasks.map((t) => [t.n, []]));
  for (const t of tasks) for (const d of t.deps) dependents.get(d)?.push(t.n);
  /** @type {Map<number, number>} */
  const memo = new Map();
  const length = (/** @type {number} */ n) => {
    const cached = memo.get(n);
    if (cached !== undefined) return cached;
    const next = dependents.get(n) ?? [];
    const value = 1 + (next.length ? Math.max(...next.map(length)) : 0);
    memo.set(n, value);
    return value;
  };
  return new Map(tasks.map((t) => [t.n, length(t.n)]));
};
