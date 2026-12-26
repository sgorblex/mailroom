#!/usr/bin/env bash
# Runs a test command (the arguments) once no other suite is running on this machine, from this
# checkout or another, and leaves one core to whatever else runs there: suites started together each
# take longer than one after another, and starve the rest.
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <test command> [args...]" >&2
  exit 2
fi

# Not under $TMPDIR or $XDG_RUNTIME_DIR, which differ between the shells of one user.
lock=/tmp/mailroom-test-suite-$(id -u).lock

cores=$(getconf _NPROCESSORS_ONLN)
workers=$((cores > 1 ? cores - 1 : 1))
export PYTEST_XDIST_AUTO_NUM_WORKERS=${PYTEST_XDIST_AUTO_NUM_WORKERS:-$workers}
export VITEST_MAX_WORKERS=${VITEST_MAX_WORKERS:-$workers}

# macOS has no flock.
if ! command -v flock >/dev/null; then
  exec "$@"
fi

exec 9>>"$lock"
if ! flock -n 9; then
  echo "Waiting for the tests running in $(tail -n 1 "$lock")" >&2
  flock 9
fi
echo "$PWD" >"$lock"

# A signal to this process alone waits for the tests, rather than free the lock while they run on.
trap : TERM HUP

# Without the lock's descriptor: a server the tests leave behind must not hold it.
"$@" 9>&-
