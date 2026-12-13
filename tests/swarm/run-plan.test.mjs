import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRunPlan,
  isRunPlan,
  checkEpicPlan,
  globWithin,
  flatRunPlan,
  epicChainLengths,
  RunPlanError,
} from '../../packs/superagent/run-plan.js';
import { parsePlan } from '../../packs/superagent/plan.js';

const RUN_PLAN = `# Billing Run Plan

**Goal:** invoices end to end.

## Contracts

### Contract: \`src/contracts/invoice.js\`

\`\`\`js
export const FIELDS = ['id', 'amount'];
\`\`\`

## Epics

### Epic core: Invoice model

**Depends on:** —
**Writes:** \`src/core/**\`, \`tests/core/**\`
**Verify:** \`npm test -- core\`

Build the invoice model on the contract.

\`\`\`js
// an example that is not a contract
\`\`\`

### Epic api: Invoice API

**Depends on:** core
**Writes:** \`src/api/**\`
**Plan:** \`docs/plans/api.md\`

Expose the model.

### Epic cli: Invoice CLI

**Depends on:** —
**Writes:** \`src/cli/**\`

## Notes

Not part of any epic.
`;

test('a run plan is recognised by its Epics section, outside code fences', () => {
  assert.equal(isRunPlan(RUN_PLAN), true);
  assert.equal(isRunPlan('# Plan\n\n### Task 1: x\n'), false);
  assert.equal(isRunPlan('# Plan\n\n```md\n## Epics\n```\n'), false);
});

test('parseRunPlan reads contracts and epics', () => {
  const plan = parseRunPlan(RUN_PLAN);
  assert.equal(plan.title, 'Billing Run Plan');
  assert.deepEqual(plan.contracts, [
    { path: 'src/contracts/invoice.js', content: "export const FIELDS = ['id', 'amount'];\n" },
  ]);
  assert.deepEqual(
    plan.epics.map((e) => [e.slug, e.title, e.deps, e.writeGlobs, e.verify, e.planPath]),
    [
      ['core', 'Invoice model', [], ['src/core/**', 'tests/core/**'], 'npm test -- core', null],
      ['api', 'Invoice API', ['core'], ['src/api/**'], null, 'docs/plans/api.md'],
      ['cli', 'Invoice CLI', [], ['src/cli/**'], null, null],
    ],
  );
  assert.match(plan.epics[0].goal, /^Build the invoice model on the contract\./);
  assert.match(plan.epics[0].goal, /an example that is not a contract/);
  assert.ok(!plan.epics[2].goal.includes('Not part of any epic'));
});

const bad = (text, pattern) =>
  assert.throws(
    () => parseRunPlan(text),
    (e) => e instanceof RunPlanError && pattern.test(e.message),
  );
const epic = (slug, deps, writes) =>
  `### Epic ${slug}: ${slug}\n\n**Depends on:** ${deps}\n**Writes:** ${writes}\n\nGoal.\n`;

test('parseRunPlan rejects broken run plans', () => {
  bad('# P\n\n## Epics\n\nnothing\n', /no "### Epic" headings/);
  bad(`# P\n\n## Epics\n\n${epic('Bad_Slug', '—', '`a/**`')}`, /lowercase/);
  bad(`# P\n\n## Epics\n\n${epic('a', '—', '`a/**`')}${epic('a', '—', '`b/**`')}`, /appears twice/);
  bad(`# P\n\n## Epics\n\n${epic('a', '—', '')}`, /no \*\*Writes:\*\*/);
  bad(`# P\n\n## Epics\n\n${epic('a', 'zz', '`a/**`')}`, /unknown epic zz/);
  bad(`# P\n\n## Epics\n\n${epic('a', 'b', '`a/**`')}${epic('b', 'a', '`b/**`')}`, /cycle/);
  bad(
    `# P\n\n## Epics\n\n${epic('a', '—', '`src/**`')}${epic('b', '—', '`src/b/**`')}`,
    /can run at the same time/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/c.js\`\n\n\`\`\`js\nx\n\`\`\`\n\n## Epics\n\n${epic('a', '—', '`src/**`')}`,
    /may write contract src\/c\.js/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/*.js\`\n\n\`\`\`js\nx\n\`\`\`\n\n## Epics\n\n${epic('a', '—', '`a/**`')}`,
    /plain relative file path/,
  );
  bad(
    `# P\n\n## Contracts\n\n### Contract: \`src/c.js\`\n\nno block\n\n## Epics\n\n${epic('a', '—', '`a/**`')}`,
    /no code block/,
  );
});

test('epics that depend on each other may share paths', () => {
  const plan = parseRunPlan(
    `# P\n\n## Epics\n\n${epic('a', '—', '`src/**`')}${epic('b', 'a', '`src/b/**`')}`,
  );
  assert.deepEqual(
    plan.epics.map((e) => e.slug),
    ['a', 'b'],
  );
});

test('epicChainLengths weights epics by how much waits on them', () => {
  const lengths = epicChainLengths(parseRunPlan(RUN_PLAN).epics);
  assert.deepEqual(
    [...lengths],
    [
      ['core', 2],
      ['api', 1],
      ['cli', 1],
    ],
  );
});

test('checkEpicPlan keeps tasks inside the epic and off the contracts', () => {
  const plan = parsePlan(
    '# E\n\n### Task 1: a\n\n- Create: `src/core/a.js`\n\n### Task 2: b\n\n- Modify: `src/api/x.js`\n- Modify: `src/contracts/invoice.js`\n',
  );
  assert.deepEqual(
    checkEpicPlan(plan, { writeGlobs: ['src/core/**'], contracts: ['src/contracts/invoice.js'] }),
    [
      "Task 2 names src/api/x.js, outside this epic's paths (src/core/**)",
      'Task 2 names contract src/contracts/invoice.js; contracts are read-only for tasks',
    ],
  );
});

test('a flat plan becomes one epic that may write anything', () => {
  const run = flatRunPlan({ title: 'Flat', tasks: [] });
  assert.deepEqual(run.contracts, []);
  assert.equal(run.epics.length, 1);
  assert.equal(run.epics[0].slug, 'main');
  assert.deepEqual(run.epics[0].writeGlobs, ['**']);
});

test('nested fences: an example run plan inside a longer fence is not a run plan', () => {
  const example = ['````markdown', '## Epics', '```js', 'x();', '```', '## Epics', '````'].join(
    '\n',
  );
  assert.equal(isRunPlan(`# Plan\n${example}\n`), false);
  assert.equal(isRunPlan(`# Plan\n${example}\n## Epics\n`), true);
  const plan = parseRunPlan(
    [
      '# R',
      '## Contracts',
      '### Contract: `docs/api.md`',
      '````markdown',
      'Call it like this:',
      '```js',
      'api();',
      '```',
      '````',
      '## Epics',
      '### Epic one: One',
      '**Depends on:** —',
      '**Writes:** `src/**`',
      'Do it.',
    ].join('\n'),
  );
  assert.equal(plan.contracts[0].content, 'Call it like this:\n```js\napi();\n```\n');
});

test("globWithin keeps a file or glob inside the epic's own globs", () => {
  assert.equal(globWithin('src/core/x.js', ['src/core/**']), true, 'a file under a ** glob');
  assert.equal(globWithin('src/core/*', ['src/core/*']), true, 'an equal glob');
  assert.equal(globWithin('src/core/**', ['src/core/**']), true, 'an equal glob with **');
  assert.equal(globWithin('src/core/x/*.js', ['src/core/**']), true, 'a glob under a ** prefix');
  assert.equal(globWithin('anything/at/all.js', ['**']), true, 'everything is inside **');
  assert.equal(globWithin('src/core/**', ['src/core/*']), false, 'a ** glob is wider than *');
  assert.equal(globWithin('src/core/deep/x.js', ['src/core/*']), false, 'a file below a * glob');
  assert.equal(globWithin('src/**.js', ['src/*.js']), false, 'a wider glob is not inside');
  assert.equal(globWithin('src/corex/a.js', ['src/core/**']), false, 'a prefix must end at /');
});

test('checkEpicPlan rejects a task glob wider than the epic glob', () => {
  const plan = parsePlan('# E\n\n### Task 1: a\n\n- Create: `src/core/**`\n');
  assert.deepEqual(checkEpicPlan(plan, { writeGlobs: ['src/core/*'], contracts: [] }), [
    "Task 1 names src/core/**, outside this epic's paths (src/core/*)",
  ]);
});

test('a CRLF run plan parses the same as an LF one', () => {
  const crlf = RUN_PLAN.replace(/\n/g, '\r\n');
  assert.equal(isRunPlan(crlf), true);
  assert.deepEqual(parseRunPlan(crlf), parseRunPlan(RUN_PLAN));
});

test('"none" cannot name an epic; repeated dependencies count once', () => {
  bad(`# P\n\n## Epics\n\n${epic('none', '—', '`src/a/**`')}`, /"none" cannot name an epic/);
  const plan = parseRunPlan(
    `# P\n\n## Epics\n\n${epic('core', '—', '`src/a/**`')}\n${epic('api', 'core, `core`', '`src/b/**`')}\n${epic('cli', 'None', '`src/c/**`')}`,
  );
  assert.deepEqual(
    plan.epics.map((e) => [e.slug, e.deps]),
    [
      ['core', []],
      ['api', ['core']],
      ['cli', []],
    ],
  );
});
