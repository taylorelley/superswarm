// @ts-check
/**
 * Read a run plan: the epic layer above superagent's task plans. A run
 * plan names its epics (each with the paths it may write and the epics it
 * waits for) and the contracts every epic builds against. The human
 * approves it once; each epic's task plan is either named here (`**Plan:**`)
 * or written by the lead in a PLAN_EPIC job. Pure: text in, data out.
 */
import { globMatches, globsOverlap } from '../../swarm/pack-api.js';
import { criticalPathLengths, createFenceTracker } from './plan.js';

/**
 * @typedef {{ path: string, content: string }} Contract
 * @typedef {{ slug: string, title: string, goal: string, deps: string[], writeGlobs: string[], verify: string | null, planPath: string | null }} EpicSpec
 * @typedef {{ title: string, contracts: Contract[], epics: EpicSpec[] }} RunPlan
 */

export class RunPlanError extends Error {}

const H2 = /^##\s+(.*)$/;
const CONTRACT_HEADING = /^###\s+Contract:\s*`([^`]+)`\s*$/;
const EPIC_HEADING = /^###\s+Epic\s+([^\s:]+)\s*:\s*(.*)$/;
const FIELD = /^\*\*(Depends on|Writes|Verify|Plan):\*\*\s*(.*)$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** True when the plan has an `## Epics` section outside code fences. */
export const isRunPlan = (/** @type {string} */ text) => {
  const fence = createFenceTracker();
  for (const line of text.split(/\r?\n/)) {
    if (!fence.step(line) && !fence.inFence && /^##\s+Epics\s*$/.test(line)) return true;
  }
  return false;
};

/** @param {string} text */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());

/**
 * @param {string} text
 * @returns {RunPlan}
 */
export const parseRunPlan = (text) => {
  const lines = text.split(/\r?\n/);
  const titleLine = lines.find((line) => /^#\s+/.test(line));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : 'Untitled run plan';

  /** @type {{ path: string, content: string[] | null, inBlock: boolean }[]} */
  const contracts = [];
  /** @type {(EpicSpec & { body: string[] })[]} */
  const epics = [];
  /** @type {'none' | 'contracts' | 'epics'} */
  let section = 'none';
  const fence = createFenceTracker();
  /** @type {(typeof contracts)[number] | null} */
  let contract = null;
  /** @type {(typeof epics)[number] | null} */
  let epic = null;

  for (const line of lines) {
    const wasInFence = fence.inFence;
    if (fence.step(line)) {
      if (contract && contract.content === null && !wasInFence) {
        contract.content = [];
        contract.inBlock = true;
      } else if (contract?.inBlock && wasInFence) {
        contract.inBlock = false;
        contract = null;
      } else {
        epic?.body.push(line);
      }
      continue;
    }
    if (fence.inFence) {
      if (contract?.inBlock) contract.content?.push(line);
      else epic?.body.push(line);
      continue;
    }
    const h2 = line.match(H2);
    if (h2) {
      const name = h2[1].trim();
      section = name === 'Contracts' ? 'contracts' : name === 'Epics' ? 'epics' : 'none';
      contract = null;
      epic = null;
      continue;
    }
    if (section === 'contracts') {
      const c = line.match(CONTRACT_HEADING);
      if (c) {
        contract = { path: c[1].trim(), content: null, inBlock: false };
        contracts.push(contract);
      }
      continue;
    }
    if (section === 'epics') {
      const e = line.match(EPIC_HEADING);
      if (e) {
        epic = {
          slug: e[1],
          title: e[2].trim(),
          goal: '',
          deps: [],
          writeGlobs: [],
          verify: null,
          planPath: null,
          body: [],
        };
        epics.push(epic);
        continue;
      }
      if (!epic) continue;
      const field = line.match(FIELD);
      if (field) {
        const [, name, value] = field;
        if (name === 'Depends on') {
          const listed = value.replace(/`/g, '').trim();
          epic.deps = /^(none|[—–-]+)?$/i.test(listed)
            ? []
            : [...new Set(listed.split(/[,\s]+/).filter(Boolean))];
        } else if (name === 'Writes') epic.writeGlobs = backticked(value);
        else if (name === 'Verify') epic.verify = backticked(value)[0] ?? null;
        else if (name === 'Plan') epic.planPath = backticked(value)[0] ?? null;
        continue;
      }
      epic.body.push(line);
    }
  }

  /** @type {RunPlan} */
  const plan = {
    title,
    contracts: contracts.map((c) => {
      if (c.content === null) {
        throw new RunPlanError(`contract ${c.path} has no code block with its content`);
      }
      return { path: c.path, content: `${c.content.join('\n')}\n` };
    }),
    epics: epics.map(({ body, ...e }) => ({ ...e, goal: body.join('\n').trim() })),
  };
  validateRunPlan(plan);
  return plan;
};

/** @param {RunPlan} plan */
const validateRunPlan = (plan) => {
  if (!plan.epics.length) throw new RunPlanError('the ## Epics section has no "### Epic" headings');
  const contractPaths = new Set();
  for (const c of plan.contracts) {
    if (/[*?[\]{}]/.test(c.path) || c.path.startsWith('/') || c.path.split('/').includes('..')) {
      throw new RunPlanError(`contract path ${c.path} must be a plain relative file path`);
    }
    if (contractPaths.has(c.path)) throw new RunPlanError(`contract ${c.path} appears twice`);
    contractPaths.add(c.path);
  }
  const slugs = new Set();
  for (const e of plan.epics) {
    if (!SLUG.test(e.slug)) {
      throw new RunPlanError(
        `epic slug "${e.slug}" must be lowercase letters, digits and dashes (at most 40)`,
      );
    }
    if (e.slug === 'none') {
      throw new RunPlanError('"none" cannot name an epic: **Depends on:** none means no epics');
    }
    if (slugs.has(e.slug)) throw new RunPlanError(`epic ${e.slug} appears twice`);
    slugs.add(e.slug);
    if (!e.writeGlobs.length) {
      throw new RunPlanError(`epic ${e.slug} has no **Writes:** paths`);
    }
    for (const c of plan.contracts) {
      if (e.writeGlobs.some((g) => globMatches(g, c.path))) {
        throw new RunPlanError(
          `epic ${e.slug} may write contract ${c.path}; contracts change only by an architect decision`,
        );
      }
    }
  }
  for (const e of plan.epics) {
    for (const d of e.deps) {
      if (d === e.slug) throw new RunPlanError(`epic ${e.slug} depends on itself`);
      if (!slugs.has(d)) throw new RunPlanError(`epic ${e.slug} depends on unknown epic ${d}`);
    }
  }
  assertAcyclic(plan.epics);
  const reach = reachability(plan.epics);
  for (const a of plan.epics) {
    for (const b of plan.epics) {
      if (a.slug >= b.slug) continue;
      if (reach(a.slug, b.slug) || reach(b.slug, a.slug)) continue;
      const clash = a.writeGlobs.find((g) => b.writeGlobs.some((h) => globsOverlap(g, h)));
      if (clash) {
        throw new RunPlanError(
          `epics ${a.slug} and ${b.slug} can run at the same time but both may write ${clash}; ` +
            'make one depend on the other or split the paths',
        );
      }
    }
  }
};

/** @param {EpicSpec[]} epics */
const epicNumbers = (epics) => new Map(epics.map((e, i) => [e.slug, i + 1]));

/** @param {EpicSpec[]} epics */
const assertAcyclic = (epics) => {
  const bySlug = new Map(epics.map((e) => [e.slug, e]));
  const state = new Map();
  const visit = (/** @type {string} */ slug, /** @type {string[]} */ trail) => {
    if (state.get(slug) === 'done') return;
    if (state.get(slug) === 'active') {
      throw new RunPlanError(`epic dependency cycle: ${[...trail, slug].join(' → ')}`);
    }
    state.set(slug, 'active');
    for (const d of bySlug.get(slug)?.deps ?? []) visit(d, [...trail, slug]);
    state.set(slug, 'done');
  };
  for (const e of epics) visit(e.slug, []);
};

/** Whether `from` (transitively) depends on `to`. @param {EpicSpec[]} epics */
const reachability = (epics) => {
  const bySlug = new Map(epics.map((e) => [e.slug, e]));
  return (/** @type {string} */ from, /** @type {string} */ to) => {
    const seen = new Set();
    const stack = [...(bySlug.get(from)?.deps ?? [])];
    while (stack.length) {
      const s = /** @type {string} */ (stack.pop());
      if (s === to) return true;
      if (seen.has(s)) continue;
      seen.add(s);
      stack.push(...(bySlug.get(s)?.deps ?? []));
    }
    return false;
  };
};

/**
 * Longest chain of epics from each epic to the end of the run, itself
 * included: the scheduler weights an epic's tasks by it.
 * @param {Pick<EpicSpec, 'slug' | 'deps'>[]} epics
 * @returns {Map<string, number>}
 */
export const epicChainLengths = (epics) => {
  const order = epicNumbers(/** @type {EpicSpec[]} */ (epics));
  const lengths = criticalPathLengths(
    epics.map((e) => ({
      n: /** @type {number} */ (order.get(e.slug)),
      deps: e.deps.map((d) => /** @type {number} */ (order.get(d))),
    })),
  );
  return new Map(epics.map((e) => [e.slug, lengths.get(order.get(e.slug) ?? 0) ?? 1]));
};

/**
 * What is wrong with an epic's task plan, as lines for the lead to fix.
 * Every file a task names must fall inside the epic's write paths, and no
 * task may name a contract.
 * @param {import('./plan.js').Plan} plan
 * @param {{ writeGlobs: string[], contracts: string[] }} epic
 * @returns {string[]}
 */
export const checkEpicPlan = (plan, { writeGlobs, contracts }) => {
  /** @type {string[]} */
  const problems = [];
  for (const t of plan.tasks) {
    for (const file of t.writeGlobs) {
      if (contracts.some((c) => globMatches(file, c) || globMatches(c, file))) {
        problems.push(`Task ${t.n} names contract ${file}; contracts are read-only for tasks`);
      } else if (!globWithin(file, writeGlobs)) {
        problems.push(
          `Task ${t.n} names ${file}, outside this epic's paths (${writeGlobs.join(', ')})`,
        );
      }
    }
  }
  return problems;
};

/**
 * Is a write glob (a task's, or a lead's ruling) inside the epic's write
 * globs? A plain path is inside when an outer glob matches it. A glob is
 * inside when it is one of the outer globs, or sits under an outer `dir/**`
 * prefix. Outer `**` contains everything. Anything else is not inside.
 * @param {string} glob
 * @param {string[]} outerGlobs
 * @returns {boolean}
 */
export const globWithin = (glob, outerGlobs) => {
  if (outerGlobs.includes('**')) return true;
  if (!/[*?[]/.test(glob)) return outerGlobs.some((g) => globMatches(g, glob));
  if (outerGlobs.includes(glob)) return true;
  return outerGlobs.some((g) => g.endsWith('/**') && glob.startsWith(g.slice(0, -2)));
};

/**
 * A flat superagent plan as a run plan of one epic, `main`, that may write
 * anything: phase 1's shape.
 * @param {import('./plan.js').Plan} plan
 * @returns {RunPlan}
 */
export const flatRunPlan = (plan) => ({
  title: plan.title,
  contracts: [],
  epics: [
    {
      slug: 'main',
      title: plan.title,
      goal: '',
      deps: [],
      writeGlobs: ['**'],
      verify: null,
      planPath: null,
    },
  ],
});
