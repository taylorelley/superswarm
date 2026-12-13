import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBlock,
  parseDecision,
  leadDecisionProblems,
  architectDecisionProblems,
  isThreePartRuling,
} from '../../packs/superagent/decisions.js';

const reply = (json) =>
  `I looked at it.\n\n<<<SWARM-DECISION\n${JSON.stringify(json)}\nSWARM-DECISION>>>\n`;

test('extractBlock returns the last complete block', () => {
  const text = '<<<X\nfirst\nX>>>\nprose\n<<<X\nsecond\nline\nX>>>\n<<<X\nunclosed';
  assert.equal(extractBlock(text, 'X'), 'second\nline');
  assert.equal(extractBlock('nothing', 'X'), null);
});

test('a valid lead decision parses', () => {
  const r = parseDecision(
    reply({ decision: 'revise_task', brief: 'Do it this way.', ruling: 'narrower scope' }),
    'lead',
  );
  assert.deepEqual(r, {
    ok: true,
    decision: { decision: 'revise_task', brief: 'Do it this way.', ruling: 'narrower scope' },
  });
});

test('parseDecision explains what is wrong', () => {
  assert.deepEqual(parseDecision('no block', 'lead'), {
    ok: false,
    problems: ['no <<<SWARM-DECISION … SWARM-DECISION>>> block'],
  });
  const notJson = parseDecision('<<<SWARM-DECISION\n{nope\nSWARM-DECISION>>>', 'lead');
  assert.equal(notJson.ok, false);
  assert.match(notJson.problems[0], /not JSON/);
  assert.deepEqual(parseDecision(reply({ decision: 'shrug' }), 'lead').problems, [
    '"decision" must be one of revise_task, split_task, accept, contract_change, abort_epic',
  ]);
});

test('each lead decision has its required fields', () => {
  assert.deepEqual(leadDecisionProblems({ decision: 'revise_task', ruling: 'r' }), [
    '"brief" is required: the full new task brief',
  ]);
  assert.deepEqual(
    leadDecisionProblems({ decision: 'revise_task', ruling: 'r', brief: 'b', files: ['../x'] }),
    ['"files" must be a non-empty list of relative paths'],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'split_task', ruling: 'r', tasks: [{}] }), [
    '"tasks" must list 2 to 8 tasks',
  ]);
  assert.deepEqual(
    leadDecisionProblems({
      decision: 'split_task',
      ruling: 'r',
      tasks: [
        { title: 'a', brief: 'b', files: ['src/a.js'] },
        { title: 'c', brief: 'd' },
      ],
    }),
    ['tasks[1].files must be a non-empty list of relative paths'],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'accept', ruling: 'fine' }), [
    'an accept "ruling" reads "<what> — <why> — <cost if wrong>"',
  ]);
  assert.deepEqual(
    leadDecisionProblems({
      decision: 'accept',
      ruling: 'Leave the slow path — only admins hit it — a slow admin page',
    }),
    [],
  );
  assert.deepEqual(leadDecisionProblems({ decision: 'contract_change', ruling: 'r' }), [
    '"request" is required: what must change and why',
  ]);
  assert.deepEqual(leadDecisionProblems({ decision: 'abort_epic' }), ['"reason" is required']);
  assert.deepEqual(leadDecisionProblems({ decision: 'abort_epic', reason: 'wrong idea' }), []);
});

test('architect decisions approve with files or reject', () => {
  assert.deepEqual(
    architectDecisionProblems({
      decision: 'approve',
      ruling: 'r',
      files: [{ path: 'src/c.js', content: 'x' }],
    }),
    [],
  );
  assert.deepEqual(architectDecisionProblems({ decision: 'approve', ruling: 'r' }), [
    '"files" must list each changed contract as { "path", "content" }',
  ]);
  assert.deepEqual(architectDecisionProblems({ decision: 'reject' }), ['"ruling" is required']);
  assert.equal(parseDecision(reply({ decision: 'reject', ruling: 'no' }), 'architect').ok, true);
});

test('isThreePartRuling accepts em dashes and plain dashes', () => {
  assert.ok(isThreePartRuling('a — b — c'));
  assert.ok(isThreePartRuling('a - b - c'));
  assert.ok(!isThreePartRuling('a — b'));
});

test('a task verify command must be a string or null', () => {
  assert.deepEqual(
    leadDecisionProblems({ decision: 'revise_task', ruling: 'r', brief: 'b', verify: 5 }),
    ['"verify" must be a string or null'],
  );
  assert.deepEqual(
    leadDecisionProblems({ decision: 'revise_task', ruling: 'r', brief: 'b', verify: null }),
    [],
  );
  assert.deepEqual(
    leadDecisionProblems({
      decision: 'split_task',
      ruling: 'r',
      tasks: [
        { title: 'a', brief: 'b', files: ['src/a.js'], verify: ['x'] },
        { title: 'c', brief: 'd', files: ['src/c.js'], verify: 'npm test' },
      ],
    }),
    ['tasks[0].verify must be a string or null'],
  );
});
