// @ts-check
/** Plain-text rendering of what the engine owns, for the CLI. Runs are rendered by their workflow pack. */

/** @param {number} ms */
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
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
    const packs = Object.entries(n.versions?.packs ?? {})
      .map(([id, v]) => ` ${id} ${v}`)
      .join('');
    const seen = n.is_local ? '' : `, seen ${ago(now - n.last_seen_at)} ago`;
    lines.push(
      `  ${n.is_local ? 'local' : n.name} — ${n.status} — ${n.leased}/${n.max_agent_jobs} job(s)${version}${packs}${seen}`,
    );
  }
  if (nodes.some((n) => !n.is_local && n.status !== 'REVOKED'))
    lines.push('revoke one with: superswarm nodes revoke <name>');
  return lines.join('\n');
};
