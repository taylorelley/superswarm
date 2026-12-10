// @ts-check
/**
 * The Swarm section of the sidebar panel. The broker writes a small summary
 * of its latest run to `.swarm/panel.json` whenever something changes; the
 * TUI polls that file, the same bridge superagent's panel uses for its
 * board, so the panel never talks to the broker.
 */
import fs from 'node:fs';
import path from 'node:path';

export const PANEL_FILE = 'panel.json';
export const PANEL_VERSION = 1;
/** A finished run stays on the panel this long. */
export const FINISHED_VISIBLE_MS = 24 * 3600 * 1000;
const FINISHED = ['DONE', 'FAILED', 'CANCELLED'];

/**
 * The panel's view of one run from the broker's status.
 * @param {any} run a run from `scheduler.status()`
 * @param {number} at
 */
export const panelSnapshot = (run, at) => {
  if (!run) return null;
  const tasks = run.tasks.filter((/** @type {any} */ t) => t.status !== 'CANCELLED');
  return {
    version: PANEL_VERSION,
    at,
    id: run.id,
    status: run.status,
    reason: run.reason ?? null,
    merged: tasks.filter((/** @type {any} */ t) => t.status === 'MERGED').length,
    total: tasks.length,
    escalated: tasks.filter((/** @type {any} */ t) => t.status === 'ESCALATED').length,
    running: run.leased.length,
    spentUsd: run.spent_micros / 1e6,
    budgetUsd: run.budget?.usd ?? null,
    spentTokens: run.spent_tokens,
    budgetTokens: run.budget?.tokens ?? null,
    rulings: run.rulings?.length ?? 0,
    epics: run.epics.map((/** @type {any} */ e) => ({
      slug: e.slug,
      status: e.status,
      merged: e.merged ?? 0,
      total: e.total ?? 0,
    })),
  };
};

/** Write the snapshot if it changed (ignoring `at`); never throws. @param {string} swarmDir @param {any} snapshot */
export const writePanelSnapshot = (swarmDir, snapshot) => {
  try {
    const file = path.join(swarmDir, PANEL_FILE);
    const strip = (/** @type {any} */ s) => JSON.stringify({ ...s, at: 0 });
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (strip(old) === strip(snapshot)) return false;
    } catch {
      // missing or corrupt: fall through and (re)write it
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
};

/** Path the TUI polls for changes. @param {string} projectDir */
export const panelSnapshotPath = (projectDir) => path.join(projectDir, '.swarm', PANEL_FILE);

/** True when `snap` is a finished run past its time on the panel. @param {any} snap @param {number} [now] */
export const panelExpired = (snap, now = Date.now()) =>
  Boolean(snap) && FINISHED.includes(snap.status) && now - snap.at > FINISHED_VISIBLE_MS;

/**
 * The snapshot for a project directory, or null when there is none, it is
 * unreadable, from another version, or a run that finished long ago.
 * @param {string} projectDir @param {number} [now]
 */
export const readPanelSnapshot = (projectDir, now = Date.now()) => {
  try {
    const snap = JSON.parse(fs.readFileSync(panelSnapshotPath(projectDir), 'utf8'));
    if (snap?.version !== PANEL_VERSION) return null;
    if (panelExpired(snap, now)) return null;
    return snap;
  } catch {
    return null;
  }
};

/** @param {number} usd */
const money = (usd) => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(0)}`;

/**
 * The section's rows as plain data, so `core/panel.js` only lays them out.
 * `tone` names a theme colour.
 * @param {any} snap
 * @returns {{ header: { title: string, right: string, done: number, total: number }, rows: { left: string, right?: string, tone?: string }[] } | null}
 */
export const swarmPanelRows = (snap) => {
  if (!snap) return null;
  /** @type {{ left: string, right?: string, tone?: string }[]} */
  const rows = [];
  const statusTone =
    snap.status === 'PAUSED' || snap.escalated
      ? 'warning'
      : snap.status === 'DONE'
        ? 'success'
        : 'text';
  rows.push({ left: snap.id, right: snap.status, tone: statusTone });
  if (snap.reason) rows.push({ left: `⚠ ${snap.reason}`, tone: 'warning' });
  if (snap.epics.length > 1 || (snap.epics[0] && snap.epics[0].slug !== 'main')) {
    for (const e of snap.epics) {
      const progress = e.total ? `${e.merged}/${e.total} ` : '';
      rows.push({ left: e.slug, right: `${progress}${e.status.toLowerCase()}` });
    }
  }
  const spend = [];
  if (snap.budgetUsd !== null) spend.push(`${money(snap.spentUsd)}/${money(snap.budgetUsd)}`);
  else if (snap.spentUsd > 0) spend.push(money(snap.spentUsd));
  if (snap.budgetTokens !== null) {
    spend.push(
      `${Math.round(snap.spentTokens / 1000)}k/${Math.round(snap.budgetTokens / 1000)}k tok`,
    );
  }
  const extra = [
    snap.running ? `${snap.running} running` : '',
    snap.rulings ? `${snap.rulings} ruling${snap.rulings === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (extra.length || spend.length) {
    rows.push({ left: extra.join(' · '), right: spend.join(' · ') });
  }
  return {
    header: {
      title: 'Swarm',
      right: `${snap.merged}/${snap.total}`,
      done: snap.merged,
      total: snap.total,
    },
    rows,
  };
};
