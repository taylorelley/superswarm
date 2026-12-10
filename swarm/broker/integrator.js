// @ts-check
/**
 * The merge queue. One approved task at a time: merge its commits into the
 * epic branch with `--no-ff`, verify the merged tree, and move the branch
 * with a compare-and-swap. Then, once an epic passes its final review, the
 * same for the epic into the run branch. An approved contract change goes
 * first of all: committed on the run branch and on every epic still
 * planning or executing, checked, then moved together. Git work happens in
 * worktrees of the exchange repo under `.swarm/integration/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut, isAncestor } from '../git.js';
import { casRef, casRefs, commitFiles, ensureRef } from '../exchange.js';
import { scopeGuard, runCheckTwice } from '../gate.js';
import { runSetup } from '../setup.js';
import { finalFixGlobs, getEpic, getRun, runContracts } from '../records.js';

// Paths are file names, never pathspec magic (a contract may be named `:x.txt`).
const LITERAL = '--literal-pathspecs';
import {
  applyMergeResult,
  applyIntegrateResult,
  applyContractResult,
  nextMergeCandidate,
  nextIntegration,
  nextContractChange,
} from '../transitions.js';

const firstLine = (/** @type {unknown} */ text) =>
  String(text ?? '')
    .trim()
    .split('\n')[0]
    .slice(0, 120);

/**
 * @param {{
 *   store: import('../store.js').Store,
 *   exchange: string,
 *   swarmDir: string,
 *   settings: any,
 *   verifySem: { run: <T>(fn: () => Promise<T>) => Promise<T> },
 *   setupCacheRoot: string,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 *   onRunBranch?: (runId: string) => Promise<void> | void,
 *   onRunDone?: (runId: string) => Promise<void> | void,
 *   onPublish?: (runId: string) => void,
 * }} o
 */
export const createIntegrator = ({
  store,
  exchange,
  swarmDir,
  settings,
  verifySem,
  setupCacheRoot,
  now = Date.now,
  log = () => {},
  onRunBranch = () => {},
  onRunDone = () => {},
  onPublish = () => {},
}) => {
  /** A clean worktree of the exchange repo at `sha`. @param {string} name @param {string} sha */
  const worktreeAt = async (name, sha) => {
    const dir = path.join(swarmDir, 'integration', name);
    if (fs.existsSync(path.join(dir, '.git'))) {
      await git(dir, ['merge', '--abort'], { allowFail: true });
      await git(dir, ['checkout', '-q', '--detach', '--force', sha]);
      await git(dir, ['clean', '-q', '-fd']);
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
      await git(exchange, ['worktree', 'prune']);
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git(exchange, ['worktree', 'add', '-q', '--detach', dir, sha]);
    }
    return dir;
  };

  /**
   * Setup, then each check command, on the tree in `dir`.
   * @param {string} dir @param {(string | null)[]} commands
   * @returns {Promise<{ ok: true } | { ok: false, setupFailed?: boolean, output: string }>}
   */
  const check = async (dir, commands) => {
    const unique = [...new Set(commands.filter(Boolean))];
    if (!unique.length) return { ok: true };
    const setup = await runSetup({
      dir,
      setup: settings.setup,
      setupCache: settings.setupCache,
      keyFiles: settings.setupKeyFiles,
      cacheRoot: setupCacheRoot,
    });
    if (!setup.ok)
      return { ok: false, setupFailed: true, output: `setup failed:\n${setup.output ?? ''}` };
    for (const command of unique) {
      const r = await verifySem.run(() =>
        runCheckTwice(/** @type {string} */ (command), { cwd: dir }),
      );
      if (r.flaky) log(`check "${command}" failed once and then passed: flaky`);
      if (!r.ok)
        return {
          ok: false,
          output: `\`${command}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n\n${r.output}`,
        };
    }
    return { ok: true };
  };

  /** @param {string} dir */
  const conflictedFiles = async (dir) =>
    // -z: paths come out literally, not C-quoted (as non-ASCII names would be).
    (await git(dir, ['diff', '-z', '--name-only', '--diff-filter=U'])).stdout
      .split('\0')
      .filter(Boolean);

  /** @param {any} task */
  const mergeTask = async (task) => {
    const epic = getEpic(store, task.epic_id);
    const ref = `refs/heads/${epic.branch}`;
    const tip = await ensureRef(exchange, ref, epic.tip_sha);
    if (await isAncestor(exchange, task.head_sha, tip)) {
      // Merged before a crash, but not recorded.
      applyMergeResult(store, now(), task.id, { ok: true, mergeSha: tip });
      return;
    }
    const scope = await scopeGuard({
      cwd: exchange,
      base: task.fork_sha,
      head: task.head_sha,
      writeGlobs: JSON.parse(task.write_globs),
      protectedGlobs: [...settings.protected, ...runContracts(store, task.run_id)],
      maxChangedFiles: settings.maxChangedFiles,
    });
    if (!scope.ok) {
      applyMergeResult(store, now(), task.id, { error: `scope: ${scope.violations.join('; ')}` });
      return;
    }
    const dir = await worktreeAt(epic.id, tip);
    const merge = await git(
      dir,
      [
        'merge',
        '-q',
        '--no-ff',
        '--no-edit',
        '-m',
        `superswarm: merge task ${task.n}: ${task.title}`,
        task.head_sha,
      ],
      { allowFail: true },
    );
    if (merge.code !== 0) {
      const files = await conflictedFiles(dir);
      await git(dir, ['merge', '--abort'], { allowFail: true });
      if (files.length) applyMergeResult(store, now(), task.id, { conflict: true, files });
      else applyMergeResult(store, now(), task.id, { error: merge.stderr });
      return;
    }
    const verdict = await check(dir, [task.verify_cmd, epic.verify_cmd, settings.verify]);
    if (!verdict.ok) {
      applyMergeResult(
        store,
        now(),
        task.id,
        'setupFailed' in verdict && verdict.setupFailed
          ? { error: verdict.output }
          : { verifyFailed: true, output: verdict.output },
      );
      return;
    }
    const mergeSha = await gitOut(dir, ['rev-parse', 'HEAD']);
    if (!(await casRef(exchange, ref, mergeSha, tip))) {
      applyMergeResult(store, now(), task.id, { error: `${epic.branch} moved during the merge` });
      return;
    }
    applyMergeResult(store, now(), task.id, { ok: true, mergeSha });
    log(`merged task ${task.n} into ${epic.branch} at ${mergeSha.slice(0, 10)}`);
  };

  /** @param {any} epic */
  const integrateEpic = async (epic) => {
    const run = store.get('SELECT * FROM runs WHERE id = ?', epic.run_id);
    const epicRef = `refs/heads/${epic.branch}`;
    const runRef = `refs/heads/${run.run_branch}`;
    let tip = await ensureRef(exchange, epicRef, epic.tip_sha);
    const checks = [settings.verify, epic.verify_cmd];

    if (epic.final_head && epic.final_head !== tip) {
      if (!(await isAncestor(exchange, tip, epic.final_head))) {
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: 'the final fix does not build on the epic branch',
        });
        return;
      }
      const scope = await scopeGuard({
        cwd: exchange,
        base: tip,
        head: epic.final_head,
        writeGlobs: finalFixGlobs(store, epic.id),
        protectedGlobs: [...settings.protected, ...runContracts(store, run.id)],
        maxChangedFiles: settings.maxChangedFiles,
      });
      if (!scope.ok) {
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: `scope: ${scope.violations.join('; ')}`,
        });
        return;
      }
      const dir = await worktreeAt(epic.id, epic.final_head);
      const verdict = await check(dir, checks);
      if (!verdict.ok) {
        applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
        return;
      }
      if (!(await casRef(exchange, epicRef, epic.final_head, tip))) {
        applyIntegrateResult(store, now(), epic.id, { ok: false, output: `${epic.branch} moved` });
        return;
      }
      tip = epic.final_head;
    }

    const runTip = await gitOut(exchange, ['rev-parse', runRef]);
    let runSha = runTip;
    if (!(await isAncestor(exchange, tip, runTip))) {
      const dir = await worktreeAt(`run-${run.id}`, runTip);
      const merge = await git(
        dir,
        [
          'merge',
          '-q',
          '--no-ff',
          '--no-edit',
          '-m',
          `superswarm: merge ${epic.slug} (${epic.title})`,
          tip,
        ],
        { allowFail: true },
      );
      let resolved = false;
      const contracts = runContracts(store, run.id);
      if (merge.code !== 0) {
        const files = await conflictedFiles(dir);
        if (files.length && files.every((f) => contracts.includes(f))) {
          // The run branch is authoritative for contracts: an epic past
          // EXECUTING missed a later change, so keep the run branch's version.
          await git(dir, [LITERAL, 'checkout', '--ours', '--', ...files]);
          await git(dir, [LITERAL, 'add', '--', ...files]);
          await git(dir, ['commit', '-q', '--no-edit']);
          resolved = true;
        } else {
          await git(dir, ['merge', '--abort'], { allowFail: true });
          applyIntegrateResult(store, now(), epic.id, {
            ok: false,
            output: files.length ? `merge conflict in ${files.join(', ')}` : merge.stderr,
          });
          return;
        }
      } else if (contracts.length) {
        // A clean merge can still bring back an older contract (the epic kept
        // a version the run branch has since replaced): restore the run's.
        const kept = (
          await git(exchange, [
            LITERAL,
            'ls-tree',
            '-r',
            '-z',
            '--name-only',
            runTip,
            '--',
            ...contracts,
          ])
        ).stdout
          .split('\0')
          .filter(Boolean);
        if (kept.length) {
          await git(dir, [LITERAL, 'checkout', runTip, '--', ...kept]);
          const same = await git(dir, ['diff', '--cached', '--quiet'], { allowFail: true });
          if (same.code !== 0) {
            await git(dir, ['commit', '-q', '--amend', '--no-edit']);
            resolved = true;
          }
        }
      }
      // The run branch had nothing else: the merged tree is the epic's verified tree.
      if (resolved || runTip !== epic.fork_sha) {
        const verdict = await check(dir, checks);
        if (!verdict.ok) {
          applyIntegrateResult(store, now(), epic.id, { ok: false, output: verdict.output });
          return;
        }
      }
      runSha = await gitOut(dir, ['rev-parse', 'HEAD']);
      if (!(await casRef(exchange, runRef, runSha, runTip))) {
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: `${run.run_branch} moved`,
        });
        return;
      }
    }
    // Publish first, so a run is never DONE before its branch is in the repository.
    await onRunBranch(run.id);
    const { runDone } = applyIntegrateResult(store, now(), epic.id, {
      ok: true,
      tipSha: tip,
      runSha,
    });
    log(`integrated ${epic.branch} into ${run.run_branch} at ${runSha.slice(0, 10)}`);
    if (runDone) await onRunDone(run.id);
  };

  /**
   * Commit an approved contract change on the run branch and on each epic
   * still planning or executing, or escalated before it had tasks. Tasks
   * never write contracts, so the same files on top of each tip is exact.
   * Check every tree, then move them all.
   * Epics in their final review meet the change when they integrate.
   * @param {any} run
   */
  const applyContract = async (run) => {
    const pending = JSON.parse(run.pending_contract);
    const message = `superswarm: contract change: ${firstLine(pending.ruling)}`;
    const fail = (/** @type {string} */ output) =>
      applyContractResult(store, now(), run.id, { ok: false, output });
    const runRef = `refs/heads/${run.run_branch}`;
    const runTip = await gitOut(exchange, ['rev-parse', runRef]);
    const runSha = await commitFiles({
      repo: exchange,
      parent: runTip,
      files: pending.files,
      message,
    });
    // The run tree carries every integrated epic: each one's Verify must still hold.
    const integrated = store
      .all(
        "SELECT verify_cmd FROM epics WHERE run_id = ? AND status = 'INTEGRATED' ORDER BY slug",
        run.id,
      )
      .map((e) => e.verify_cmd);
    const runCheck = await check(await worktreeAt(`run-${run.id}`, runSha), [
      settings.verify,
      ...integrated,
    ]);
    if (!runCheck.ok)
      return fail(`the run branch fails its checks with the change:\n${runCheck.output}`);
    /** @type {{ ref: string, newSha: string, oldSha: string | null }[]} */
    const updates = [{ ref: runRef, newSha: runSha, oldSha: runTip }];
    /** @type {Record<string, string>} */
    const epicTips = {};
    for (const epic of store.all(
      // An escalated epic with no tasks yet is retried by planning again from
      // its tip, so that tip takes the change too.
      `SELECT * FROM epics e WHERE run_id = ? AND (status IN ('PLANNING', 'EXECUTING')
         OR (status = 'ESCALATED' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.epic_id = e.id)))
       ORDER BY slug`,
      run.id,
    )) {
      const ref = `refs/heads/${epic.branch}`;
      const found = await git(exchange, ['rev-parse', '-q', '--verify', ref], { allowFail: true });
      const tip = found.code === 0 ? found.stdout.trim() : epic.tip_sha;
      const sha = await commitFiles({ repo: exchange, parent: tip, files: pending.files, message });
      const verdict = await check(await worktreeAt(epic.id, sha), [
        settings.verify,
        epic.verify_cmd,
      ]);
      if (!verdict.ok)
        return fail(`epic ${epic.slug} fails its checks with the change:\n${verdict.output}`);
      updates.push({ ref, newSha: sha, oldSha: found.code === 0 ? tip : null });
      epicTips[epic.id] = sha;
    }
    // Cancelled while the checks ran: move nothing. The status check and the
    // start of the publish happen in one tick, and a cancel waits for the
    // publish to be recorded, so the refs and the run never disagree.
    if (!['EXECUTING', 'PAUSED'].includes(getRun(store, run.id)?.status))
      return fail('the run was cancelled before the change was published');
    const published = await publishing(async () => {
      onPublish(run.id);
      if (!(await casRefs(exchange, updates))) {
        fail(`${run.run_branch} or an epic branch moved`);
        return false;
      }
      applyContractResult(store, now(), run.id, { ok: true, runSha, epicTips });
      return true;
    });
    if (!published) return;
    log(
      `applied a contract change to ${run.run_branch} and ${Object.keys(epicTips).length} epic(s)`,
    );
    await onRunBranch(run.id);
  };

  /** @type {Promise<unknown> | null} */
  let publish = null;
  /**
   * Run `fn`, which moves refs and records the result, as one section that
   * `quiesce` waits for.
   * @template T @param {() => Promise<T>} fn @returns {Promise<T>}
   */
  const publishing = (fn) => {
    // Mark the section before `fn` starts, so even a cancel made from inside
    // it waits for the whole section.
    const p = Promise.resolve().then(fn);
    publish = p;
    const clear = () => {
      if (publish === p) publish = null;
    };
    p.then(clear, clear);
    return p;
  };

  /** Wait until no publish is in flight. */
  const quiesce = async () => {
    while (publish) await publish.catch(() => {});
  };

  /** One unit of work; false when there was none. */
  const step = async () => {
    const run = nextContractChange(store);
    if (run) {
      try {
        await applyContract(run);
      } catch (error) {
        log(`contract change for ${run.id} failed: ${/** @type {Error} */ (error).message}`);
        applyContractResult(store, now(), run.id, {
          ok: false,
          output: /** @type {Error} */ (error).message,
        });
      }
      return true;
    }
    const task = nextMergeCandidate(store);
    if (task) {
      try {
        await mergeTask(task);
      } catch (error) {
        log(`merge of task ${task.n} failed: ${/** @type {Error} */ (error).message}`);
        applyMergeResult(store, now(), task.id, { error: /** @type {Error} */ (error).message });
      }
      return true;
    }
    const epic = nextIntegration(store);
    if (epic) {
      try {
        await integrateEpic(epic);
      } catch (error) {
        log(`integration of ${epic.slug} failed: ${/** @type {Error} */ (error).message}`);
        applyIntegrateResult(store, now(), epic.id, {
          ok: false,
          output: /** @type {Error} */ (error).message,
        });
      }
      return true;
    }
    return false;
  };

  /** @type {Promise<void> | null} */
  let loop = null;
  let again = false;
  const kick = () => {
    if (loop) {
      again = true;
      return loop;
    }
    loop = (async () => {
      try {
        do {
          again = false;
          while (await step()) {
            /* keep merging */
          }
        } while (again);
      } finally {
        loop = null;
      }
    })();
    return loop;
  };

  return {
    /** Start (or continue) draining the queue. Resolves when it is empty. */
    kick,
    /** Resolves when no merge is in progress. */
    idle: () => loop ?? Promise.resolve(),
    /** Resolves once no ref update is between moving the refs and recording it. */
    quiesce,
    publishing,
    /**
     * Run `fn` at a moment no publish is in flight, in the same tick as the
     * check, so no publish can start between the wait and `fn`.
     * @template T @param {() => T} fn @returns {Promise<T>}
     */
    whenIdle: async (fn) => {
      for (;;) {
        await quiesce();
        if (!publish) return fn();
      }
    },
  };
};
