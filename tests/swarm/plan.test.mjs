import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan, PlanError, criticalPathLengths } from '../../packs/superagent/plan.js';

const PLAN = `# Demo Implementation Plan

**Goal:** demo

## Task Order & Dependencies

| Task | Agent | Depends on | Parallel with | Shared-file note |
|---|---|---|---|---|
| 1 — Model | implementer | — | 2 | — |
| 2 — Config | implementer | — | 1 | — |
| 3 — API | implementer | 1, 2 | — | — |

---

### Task 1: Model

**Files:**
- Create: \`src/model.js\`
- Test: \`tests/model.test.js\`

**Verify:** \`npm test -- model\`

\`\`\`md
### Task 9: Not a real task
- Create: \`nope.js\`
\`\`\`

### Task 2: Config

**Files:**
- Modify: \`src/config.js:10-20\`

### Task 3: API

**Files:**
- Create: \`src/api/**\`
`;

test('parses tasks, files, verify lines and dependencies', () => {
  const plan = parsePlan(PLAN);
  assert.equal(plan.title, 'Demo Implementation Plan');
  assert.deepEqual(
    plan.tasks.map((t) => t.n),
    [1, 2, 3],
  );
  const [t1, t2, t3] = plan.tasks;
  assert.equal(t1.title, 'Model');
  assert.deepEqual(t1.writeGlobs, ['src/model.js', 'tests/model.test.js']);
  assert.equal(t1.verify, 'npm test -- model');
  assert.ok(t1.brief.startsWith('### Task 1: Model'));
  assert.ok(t1.brief.includes('Task 9: Not a real task'), 'fenced text stays in the brief');
  assert.deepEqual(t2.writeGlobs, ['src/config.js']);
  assert.equal(t2.verify, null);
  assert.deepEqual(t3.deps, [1, 2]);
  assert.deepEqual(t1.deps, []);
  assert.deepEqual(t1.readGlobs, []);
});

test('a plan without a dependency table has no dependencies', () => {
  const plan = parsePlan(
    '# P\n\n### Task 1: A\n- Create: `a.js`\n\n### Task 2: B\n- Create: `b.js`\n',
  );
  assert.deepEqual(
    plan.tasks.map((t) => t.deps),
    [[], []],
  );
});

test('rejects plans the swarm cannot schedule', () => {
  assert.throws(() => parsePlan('# Empty\n'), PlanError);
  assert.throws(() => parsePlan('# P\n### Task 1: A\nno files here\n'), /Task 1 has no Files/);
  assert.throws(
    () => parsePlan('# P\n### Task 1: A\n- Create: `a`\n### Task 1: B\n- Create: `b`\n'),
    /more than once/,
  );
  const table = (rows) =>
    `# P\n## Task Order & Dependencies\n| Task | Agent | Depends on |\n|---|---|---|\n${rows}\n` +
    '### Task 1: A\n- Create: `a`\n### Task 2: B\n- Create: `b`\n';
  assert.throws(() => parsePlan(table('| 1 | x | 7 |')), /unknown task 7/);
  assert.throws(() => parsePlan(table('| 1 | x | 1 |')), /itself/);
  assert.throws(() => parsePlan(table('| 1 | x | 2 |\n| 2 | x | 1 |')), /cycle/);
});

test('critical path lengths count the longest chain to the end', () => {
  const tasks = [
    { n: 1, deps: [] },
    { n: 2, deps: [1] },
    { n: 3, deps: [2] },
    { n: 4, deps: [] },
  ];
  const lengths = criticalPathLengths(/** @type {any} */ (tasks));
  assert.equal(lengths.get(1), 3);
  assert.equal(lengths.get(2), 2);
  assert.equal(lengths.get(3), 1);
  assert.equal(lengths.get(4), 1);
});

test('a longer fence holds shorter ones, so headings inside it are not tasks', () => {
  const text = [
    '# P',
    '### Task 1: Real',
    '**Files:**',
    '- Create: `a.js`',
    '````markdown',
    '### Task 2: Inside the example',
    '```js',
    'x();',
    '```',
    '**Files:**',
    '- Create: `b.js`',
    '````',
    '~~~',
    '### Task 3: Inside tildes',
    '~~~',
  ].join('\n');
  const plan = parsePlan(text);
  assert.deepEqual(
    plan.tasks.map((t) => t.n),
    [1],
  );
  assert.deepEqual(plan.tasks[0].writeGlobs, ['a.js']);
});

test('a CRLF plan parses the same as an LF one', () => {
  assert.deepEqual(parsePlan(PLAN.replace(/\n/g, '\r\n')), parsePlan(PLAN));
});
