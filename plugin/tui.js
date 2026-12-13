// @ts-check
/**
 * Superswarm's OpenCode 2 plugin, the TUI part (the package's `./tui`
 * export): a Swarm section in the session sidebar with the latest run in
 * this project, its epics, spend and what is running. OpenCode loads the TUI
 * parts of the plugins its server loads, so one `plugins` entry is enough.
 *
 * The broker writes `.superswarm/panel.json` whenever its latest run
 * changes; this part polls that file and never talks to the broker. Nothing
 * shows outside a swarm, and a finished run leaves after a day.
 *
 * OpenTUI and Solid are not dependencies: the host maps its own instances
 * onto virtual `opentui:runtime-module:*` ids, which resolve for a plugin
 * installed anywhere. If neither can be loaded the panel is not registered
 * and nothing else is affected. The section is filled by a reactive
 * `insert`, so bumping a signal repaints it inside the slot's own owner.
 */
import fs from 'node:fs';
import { loadSettings } from '../swarm/config.js';
import {
  panelExpired,
  panelSnapshotPath,
  readPanelSnapshot,
  swarmPanelRows,
} from '../swarm/panel.js';
import { renderPanel, panelTheme } from './panel.js';
import { debug, warn } from './log.js';

/** How often the snapshot file is re-checked. */
const POLL_MS = 1000;

/** @param {string} name */
const runtimeSpecifiers = (name) => [`opentui:runtime-module:${encodeURIComponent(name)}`, name];

/**
 * Wrap OpenTUI's Solid renderer in the `{ box, text }` the panel wants.
 * @param {any} mod
 */
export const elementFactory = (mod) => {
  const { createElement, setProp, insert } = mod ?? {};
  /** @param {string} tag @param {Record<string, unknown>} props @param {any[]} children */
  const element = (tag, props, children = []) => {
    const node = createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
      if (value !== undefined) setProp(node, key, value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      insert(node, child);
    }
    return node;
  };
  return {
    box: (/** @type {any} */ props, /** @type {any[]} */ children) =>
      element('box', props, children),
    text: (/** @type {any} */ props, /** @type {any[]} */ children) =>
      element('text', props, children),
  };
};

/**
 * Import the first specifier that yields a module passing `accept`.
 * @param {string[]} specifiers @param {(mod: any) => boolean} accept
 */
const importFirst = async (specifiers, accept) => {
  for (const specifier of specifiers) {
    try {
      const mod = await import(specifier);
      if (accept(mod)) return mod;
    } catch (err) {
      debug(`tui panel could not import ${specifier}: ${/** @type {Error} */ (err).message}`);
    }
  }
  return null;
};

/** The host runtimes the panel renders through, or null. */
export const loadRuntime = async () => {
  const solid = await importFirst(
    runtimeSpecifiers('@opentui/solid'),
    (mod) => typeof mod?.createElement === 'function' && typeof mod?.insert === 'function',
  );
  const signals = await importFirst(
    runtimeSpecifiers('solid-js'),
    (mod) => typeof mod?.createSignal === 'function',
  );
  if (!solid || !signals) return null;
  return { h: elementFactory(solid), insert: solid.insert, createSignal: signals.createSignal };
};

/** @param {string} file */
const mtimeOf = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * `deps` is not part of OpenCode's call signature: tests pass a recording
 * runtime and environment.
 * @param {any} context
 * @param {{ loadRuntime?: typeof loadRuntime, env?: NodeJS.ProcessEnv, pollMs?: number }} [deps]
 */
export const setup = async (context, deps = {}) => {
  const location = context?.location ?? context?.data?.location?.default?.();
  const directory = location?.directory ?? process.cwd();
  const settings = loadSettings({ repoRoot: directory, env: deps.env ?? process.env, warn });
  if (!settings.swarm.enabled) {
    debug('swarm disabled: no panel');
    return undefined;
  }
  const runtime = await (deps.loadRuntime ?? loadRuntime)();
  if (!runtime) {
    warn('could not load the OpenTUI runtime; the superswarm sidebar panel is not available');
    return undefined;
  }
  const { h, insert, createSignal } = runtime;
  const theme = panelTheme(context?.theme);

  const file = panelSnapshotPath(directory);
  let stamp = mtimeOf(file);
  let snapshot = stamp > 0 ? readPanelSnapshot(directory) : null;
  const [tick, setTick] = createSignal(0);
  const bump = () => setTick((/** @type {number} */ n) => n + 1);

  const poll = () => {
    const next = mtimeOf(file);
    if (next !== stamp) {
      stamp = next;
      snapshot = next > 0 ? readPanelSnapshot(directory) : null;
      bump();
    } else if (panelExpired(snapshot)) {
      // A finished run leaves the panel after its time, with no file change.
      snapshot = null;
      bump();
    }
  };
  const timer = setInterval(poll, deps.pollMs ?? POLL_MS);
  timer.unref?.();

  const release = context.ui.slot({
    append: 'sidebar.content',
    render: () => {
      const root = h.box({ width: '100%', flexDirection: 'column' }, []);
      insert(root, () => {
        tick();
        try {
          return renderPanel({ swarm: swarmPanelRows(snapshot), theme }, h);
        } catch (err) {
          debug(`tui panel: render failed: ${/** @type {Error} */ (err).message}`);
          return null;
        }
      });
      return root;
    },
  });

  debug('tui panel registered');
  return () => {
    clearInterval(timer);
    release?.();
  };
};

export default { id: 'superswarm.tui', setup };
