#!/usr/bin/env bash
# Runs the app's pytest, then mailroom-core's (its own pytest config, no app conftest), on parallel
# workers. Arguments go to both, so options only (a path or `-k` suits one of them).
# TEST_DATABASE_URL names their Postgres.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../backend"
uv run --no-sync python -m mailroom.dev.wait_for_database --url-env TEST_DATABASE_URL
uv run --no-sync pytest -q -n auto --dist worksteal "$@"
cd core
uv run --no-sync pytest -q -n auto --dist worksteal "$@"
