// @ts-check
/**
 * Superswarm's sidebar panel, as a pure function of the run snapshot: the
 * TUI part (`./tui.js`) supplies the element factory and repaints. The rows
 * come from `swarmPanelRows` (swarm/panel.js), which the broker's snapshot
 * feeds; this module only lays them out in OpenCode's 35-column sidebar.
 */

export const PANEL_WIDTH = 35;
const BOLD = 1;

/**
 * Collapse whitespace and cut to `max` columns with an ellipsis.
 * @param {unknown} text @param {number} max
 */
export const fit = (text, max) => {
  const clean = String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (clean.length <= max) return clean;
  return max <= 0 ? '' : `${clean.slice(0, max - 1)}…`;
};

/**
 * How much of `width` columns a progress bar fills: at least one column once
 * anything is done, and never all of them before everything is.
 * @param {number} done @param {number} total @param {number} width
 */
export const progressBar = (done, total, width) => {
  const room = Math.max(0, Math.floor(width));
  if (!(total > 0) || room === 0) return { filled: 0, empty: room };
  const ratio = Math.min(1, Math.max(0, done / total));
  let filled = Math.round(ratio * room);
  if (ratio > 0 && filled === 0) filled = 1;
  if (ratio < 1 && filled === room) filled = room - 1;
  return { filled, empty: room - filled };
};

/**
 * OpenCode's theme tokens as the colours the panel uses.
 * @param {any} theme
 * @returns {Record<string, any>}
 */
export const panelTheme = (theme) => {
  const text = theme?.text ?? {};
  const feedback = text.feedback ?? {};
  const base = (/** @type {any} */ token) => token?.base ?? token;
  return {
    text: text.base,
    textMuted: text.muted,
    accent: base(text.action?.primary) ?? base(feedback.info) ?? text.base,
    info: base(feedback.info),
    success: base(feedback.success),
    error: base(feedback.error),
    warning: base(feedback.warning),
  };
};

/**
 * @typedef {{ box: (props: object, children: any[]) => any, text: (props: object, children: any[]) => any }} Elements
 * @typedef {{ header: { title: string, right: string, done: number, total: number }, rows: { left: string, right?: string, tone?: string }[] }} SwarmRows
 */

/**
 * The panel's elements, or an empty list when there is no run to show.
 * @param {{ swarm: SwarmRows | null, theme?: Record<string, any>, width?: number }} model
 * @param {Elements} h
 */
export const renderPanel = ({ swarm, theme = {}, width = PANEL_WIDTH }, h) => {
  if (!swarm?.header) return [];
  const { header, rows } = swarm;
  const out = [];

  const right = header.right ?? '';
  const tail = right ? right.length + 1 : 0;
  const name = fit(header.title, width - tail);
  const gap = Math.max(0, width - name.length - tail - 1);
  const rule = [];
  if (gap > 0 && header.total) {
    const { filled, empty } = progressBar(header.done, header.total, gap);
    rule.push(h.text({ fg: theme.success }, [` ${'━'.repeat(filled)}`]));
    rule.push(h.text({ fg: theme.textMuted }, [`${'─'.repeat(empty)}${right ? ' ' : ''}`]));
  } else if (gap > 0) {
    rule.push(h.text({ fg: theme.textMuted }, [` ${'─'.repeat(gap)}${right ? ' ' : ''}`]));
  }
  out.push(
    h.box({ width: '100%', flexDirection: 'row' }, [
      h.text({ fg: theme.accent, attributes: BOLD }, [name]),
      ...rule,
      ...(right ? [h.text({ fg: theme.textMuted }, [right])] : []),
    ]),
  );

  for (const row of rows) {
    const fg = theme[row.tone ?? 'textMuted'] ?? theme.textMuted;
    if (row.right) {
      const room = width - row.right.length - 1;
      out.push(
        h.box({ width: '100%', flexDirection: 'row', justifyContent: 'space-between' }, [
          h.text({ fg }, [fit(row.left, room)]),
          h.text({ fg: theme.textMuted }, [row.right]),
        ]),
      );
    } else {
      out.push(h.text({ fg }, [fit(row.left, width)]));
    }
  }
  return out;
};
