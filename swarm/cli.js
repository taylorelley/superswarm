#!/usr/bin/env node
// @ts-check
/**
 * superswarm: run an approved superagent plan as a durable swarm run.
 * Commands are in cli-main.js; `superswarm help` lists them.
 */

// node:sqlite is stable in use but still flagged experimental; its warning
// would print on every command. Hide that one warning and nothing else.
const emitWarning = process.emitWarning;
process.emitWarning = /** @type {typeof process.emitWarning} */ (
  (warning, ...rest) => {
    if (String(warning).includes('SQLite is an experimental feature')) return;
    return emitWarning.call(process, warning, .../** @type {any[]} */ (rest));
  }
);

const { main } = await import('./cli-main.js');
main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exitCode = code;
  },
  (error) => {
    console.error(`superswarm: ${error.message}`);
    process.exitCode = 1;
  },
);
