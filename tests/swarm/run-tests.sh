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

exec node --disable-warning=ExperimentalWarning --import ./swarm/engine-api.js --test --test-concurrency=1 tests/swarm/*.test.mjs
