#!/usr/bin/env bash
# Run the swarm layer's tests: unit tests and the end-to-end runs.
set -euo pipefail
cd "$(dirname "$0")/../.."

version=$(node --version)
major=${version#v}
major=${major%%.*}
minor=${version#v*.}
minor=${minor%%.*}
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 13 ]; }; then
  echo "superswarm needs Node >= 22.13, found ${version}" >&2
  exit 1
fi

# The superagent workflow pack lives in superagent (swarm-pack/), a separate
# install. The tests load it from .deps/superagent: a link to SUPERAGENT_DIR
# when that is set (superagent's own CI does this), else a clone of
# SUPERAGENT_REF.
# TODO: default SUPERAGENT_REF to main once superagent's swarm-pack/ is
# merged there.
deps=.deps/superagent
mkdir -p .deps
if [ -n "${SUPERAGENT_DIR:-}" ]; then
  if [ ! -f "${SUPERAGENT_DIR}/swarm-pack/index.js" ]; then
    echo "SUPERAGENT_DIR=${SUPERAGENT_DIR} has no swarm-pack/index.js" >&2
    exit 1
  fi
  rm -rf "$deps"
  ln -s "$(cd "$SUPERAGENT_DIR" && pwd)" "$deps"
elif [ ! -f "$deps/swarm-pack/index.js" ] || [ -n "${SUPERAGENT_REF:-}" ]; then
  rm -rf "$deps"
  git clone --quiet --depth 1 --branch "${SUPERAGENT_REF:-claude/funny-franklin-l8j7j6}" \
    "${SUPERAGENT_REPO:-https://github.com/taylorelley/superagent.git}" "$deps"
fi
echo "superagent pack: $(cd "$deps" && pwd -P)/swarm-pack" >&2
# Every superswarm the tests start uses this pack, whatever else is installed.
SUPERSWARM_SUPERAGENT_PACK="$(pwd)/$deps"
export SUPERSWARM_SUPERAGENT_PACK

exec node --disable-warning=ExperimentalWarning --import ./swarm/engine-api.js --test --test-concurrency=1 tests/swarm/*.test.mjs
