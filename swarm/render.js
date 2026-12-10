// @ts-check
/** Plain-text rendering of the broker's status, for the CLI and `/swarm`. */
import { formatUsd } from './records.js';

const ICON = /** @type {Record<string, string>} */ ({
  BLOCKED: '·',
  READY: '○',
  IMPLEMENTING: '◐',
  IN_REVIEW: '◑',
  FIXING: '◐',
  QUEUED: '◕',
  MERGED: '●',
  ESCALATED: '!',
  CANCELLED: '×',
});

/** @param {number} ms */
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
};

/** A run of one epic named `main` is a flat plan: no epic lines. @param {any} run */
const isFlat = (run) => run.epics.length === 1 && run.epics[0].slug === 'main';

/** Spend, against the budget when there is one. @param {any} run */
const spend = (run) => {
  const parts = [];
  const usd = run.budget?.usd;
  const spent = run.spent_micros / 1e6;
  if (typeof usd === 'number') parts.push(`${formatUsd(spent)} of ${formatUsd(usd)}`);
  else if (run.spent_micros) parts.push(formatUsd(spent));
  const tokens = run.budget?.tokens;
  if (typeof tokens === 'number') parts.push(`${run.spent_tokens} of ${tokens} tokens`);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
};

/** @param {any} t */
const taskLine = (t) => {
  const round = t.fix_round ? ` (fix ${t.fix_round})` : '';
  const ruling = /\(the lead is ruling\)$/.test(t.reason ?? '');
  const why =
    t.status === 'ESCALATED' && t.reason
      ? ` — ${t.reason}${ruling ? '' : ` [retry: superswarm retry ${t.id}]`}`
      : t.status === 'CANCELLED' && t.reason
        ? ` — ${t.reason}`
        : '';
  return `${ICON[t.status] ?? '?'} ${String(t.n).padStart(2)} ${t.title} — ${t.status}${round}${why}`;
};

/**
 * @param {{ runs: any[], nodes: any[], activeJobs: number }} status
 * @param {{ now?: number, all?: boolean }} [o]
 */
export const renderStatus = (status, { now = Date.now(), all = false } = {}) => {
  if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
  const runs = all ? status.runs : status.runs.slice(0, 1);
  /** @param {string} id */
  const nodeName = (id) => {
    const node = (status.nodes ?? []).find((/** @type {any} */ n) => n.id === id);
    return !node || node.is_local ? id : node.name;
  };
  const lines = [];
  for (const run of runs) {
    const live = run.tasks.filter((/** @type {any} */ t) => t.status !== 'CANCELLED');
    const merged = live.filter((/** @type {any} */ t) => t.status === 'MERGED').length;
    lines.push(
      `${run.id} — ${run.status} — ${merged}/${live.length} merged${spend(run)} — ${run.plan_path}`,
    );
    if (run.reason) lines.push(`  ${run.reason}`);
    if (isFlat(run)) {
      const epic = run.epics[0];
      if (!['EXECUTING', 'INTEGRATED'].includes(epic.status)) {
        lines.push(`  epic ${epic.slug}: ${epic.status}${epic.reason ? ` — ${epic.reason}` : ''}`);
      }
      for (const t of run.tasks) lines.push(`  ${taskLine(t)}`);
    } else {
      for (const epic of run.epics) {
        const progress = epic.total ? ` ${epic.merged}/${epic.total}` : '';
        const retry = epic.status === 'ESCALATED' ? ` [retry: superswarm retry ${epic.id}]` : '';
        lines.push(
          `  epic ${epic.slug}: ${epic.status}${progress}${epic.reason ? ` — ${epic.reason}` : ''}${retry}`,
        );
        for (const t of run.tasks.filter((/** @type {any} */ x) => x.epic === epic.slug)) {
          lines.push(`    ${taskLine(t)}`);
        }
      }
    }
    if (run.leased.length) {
      lines.push('  running:');
      for (const j of run.leased) {
        const where = [j.n ? `task ${j.n}` : '', j.epic && !isFlat(run) ? `of ${j.epic}` : '']
          .filter(Boolean)
          .join(' ');
        lines.push(
          `    ${j.kind}${where ? ` ${where}` : ''} on ${nodeName(j.lease_node)} (${ago(now - j.updated_at)})`,
        );
      }
    }
    if (run.rulings?.length) {
      lines.push(`  ${run.rulings.length} ruling(s): superswarm rulings ${run.id}`);
    }
    if (run.status === 'DONE') {
      lines.push(`  result: branch ${run.run_branch}`);
      if (!isFlat(run)) lines.push(`  stacked PRs: superswarm stack ${run.id}`);
    }
  }
  const remote = (status.nodes ?? []).filter(
    (/** @type {any} */ n) => !n.is_local && n.status !== 'REVOKED',
  );
  if (remote.length) {
    lines.push(
      `nodes: ${remote.map((/** @type {any} */ n) => `${n.name} ${n.status.toLowerCase()}`).join(', ')}`,
    );
  }
  return lines.join('\n');
};

/**
 * The broker's nodes, for `superswarm nodes`.
 * @param {{ nodes: any[], remote: { host: string, port: number, fingerprint: string } | null }} o
 * @param {{ now?: number }} [opts]
 */
export const renderNodes = ({ nodes, remote }, { now = Date.now() } = {}) => {
  const lines = [
    remote
      ? `listening for remote nodes on https://${remote.host}:${remote.port}`
      : 'not listening for remote nodes: superswarm invite starts that',
  ];
  for (const n of nodes) {
    const version = n.versions?.superswarm ? ` superswarm ${n.versions.superswarm}` : '';
    const seen = n.is_local ? '' : `, seen ${ago(now - n.last_seen_at)} ago`;
    lines.push(
      `  ${n.is_local ? 'local' : n.name} — ${n.status} — ${n.leased}/${n.max_agent_jobs} job(s)${version}${seen}`,
    );
  }
  if (nodes.some((n) => !n.is_local && n.status !== 'REVOKED'))
    lines.push('revoke one with: superswarm nodes revoke <name>');
  return lines.join('\n');
};

/** Every ruling of a run, oldest first. @param {any} run */
export const renderRulings = (run) => {
  if (!run.rulings?.length) return `Run ${run.id} has no rulings.`;
  const lines = [`Rulings in run ${run.id}:`];
  for (const r of run.rulings) {
    const p = r.payload;
    const where = [p.task ? `task ${p.task}` : '', p.epic ? `epic ${p.epic}` : '']
      .filter(Boolean)
      .join(', ');
    lines.push(
      `- ${new Date(r.at).toISOString()} ${p.by ?? 'swarm'} ${p.decision ?? ''} (${where || r.entity_id})`,
    );
    if (p.ruling) lines.push(`    ruling: ${p.ruling}`);
    if (p.escalation) lines.push(`    after: ${p.escalation}`);
    if (p.request) lines.push(`    request: ${p.request}`);
    if (p.into) lines.push(`    into: ${p.into.join('; ')}`);
    if (p.findings) lines.push(`    findings: ${p.findings}`);
  }
  return lines.join('\n');
};

/** The stack the broker published, with the PR order. @param {any} stack */
export const renderStack = (stack) => {
  const lines = [
    `Stack for run ${stack.runId} (${stack.status}), one branch per epic, bottom first:`,
  ];
  stack.layers.forEach((/** @type {any} */ l, /** @type {number} */ i) => {
    const below = i === 0 ? stack.base : stack.layers[i - 1].branch;
    lines.push(`  ${i + 1}. ${l.branch} — ${l.title} (base: ${below})`);
  });
  lines.push(
    '',
    'Open one PR per branch against the branch below it, bottom first',
    '(superagent:using-stacked-prs does this with gh-stack or plain git).',
  );
  return lines.join('\n');
};
