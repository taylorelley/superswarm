# Testing Superswarm

## The swarm suite

`bash tests/swarm/run-tests.sh` (Node 22.13 or later) runs everything in
`tests/swarm/`. No OpenCode or model is needed:

- unit tests per engine module;
- the broker and CLI driven by a fake runner module
  (`helpers/fake-runner-module.mjs`);
- end-to-end runs, including `kill -9` on the broker mid-run and remote
  nodes;
- `plugin.test.mjs`: the OpenCode plugin against a fake OpenCode context
  (skill and `/swarm` registration, the CLI wrapper, the sidebar panel with
  a recording stand-in for OpenTUI);
- `boundary.test.mjs`: the engine imports nothing outside `swarm/`, the
  superagent pack imports nothing outside itself, and how the pack is found.

### The superagent pack

The superagent workflow pack lives in superagent (`swarm-pack/`), and most
of the suite runs it. `run-tests.sh` puts a superagent checkout in
`.deps/superagent` (ignored by git) and points every superswarm the tests
start at it (`SUPERSWARM_SUPERAGENT_PACK`):

- `SUPERAGENT_DIR=/path/to/superagent` links your checkout there. Use this
  when you change the pack, and superagent's CI does the same with its own
  checkout.
- Otherwise it clones `SUPERAGENT_REPO` (default the superagent repository)
  at `SUPERAGENT_REF` into `.deps/superagent`, once. Setting
  `SUPERAGENT_REF` clones again.

Tests import pack modules as `#superagent-pack/<file>.js` (the `imports`
map in `package.json`).

### Against a real OpenCode

Checking against a real OpenCode server is a manual step, recorded in
`docs/swarm.md` ("Verified against").

## Script tests

- `tests/shell-lint/`: `scripts/lint-shell.sh`.
- `tests/version-bump/`: `scripts/bump-version.sh` (needs `jq`).
- `tests/release/`: `scripts/next-version.sh`, which picks the next release
  version.

Run each with its `test-*.sh`.
