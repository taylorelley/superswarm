// @ts-check
/** Plain-text rendering of the broker's status, for the CLI and `/swarm`. */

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

/**
 * @param {{ runs: any[], nodes: any[], activeJobs: number }} status
 * @param {{ now?: number, all?: boolean }} [o]
 */
export const renderStatus = (status, { now = Date.now(), all = false } = {}) => {
  if (!status.runs.length) return 'No swarm runs yet. Start one with: superswarm start <plan.md>';
  const runs = all ? status.runs : status.runs.slice(0, 1);
  const lines = [];
  for (const run of runs) {
    const merged = run.tasks.filter((/** @type {any} */ t) => t.status === 'MERGED').length;
    const cost = run.spent_micros ? ` · $${(run.spent_micros / 1e6).toFixed(2)}` : '';
    lines.push(
      `${run.id} — ${run.status} — ${merged}/${run.tasks.length} merged${cost} — ${run.plan_path}`,
    );
    if (run.reason) lines.push(`  ${run.reason}`);
    for (const epic of run.epics) {
      if (!['EXECUTING', 'INTEGRATED'].includes(epic.status)) {
        lines.push(`  epic ${epic.slug}: ${epic.status}${epic.reason ? ` — ${epic.reason}` : ''}`);
      }
    }
    for (const t of run.tasks) {
      const round = t.fix_round ? ` (fix ${t.fix_round})` : '';
      const why =
        t.status === 'ESCALATED' && t.reason
          ? ` — ${t.reason} [retry: superswarm retry ${t.id}]`
          : '';
      lines.push(
        `  ${ICON[t.status] ?? '?'} ${String(t.n).padStart(2)} ${t.title} — ${t.status}${round}${why}`,
      );
    }
    if (run.leased.length) {
      lines.push('  running:');
      for (const j of run.leased) {
        lines.push(
          `    ${j.kind}${j.n ? ` task ${j.n}` : ''} on ${j.lease_node} (${ago(now - j.updated_at)})`,
        );
      }
    }
    if (run.status === 'DONE') lines.push(`  result: branch ${run.run_branch}`);
  }
  return lines.join('\n');
};
