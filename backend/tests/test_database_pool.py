"""The engines' pools: their sizes from the environment, and the request's connection released
once the caller is known."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, cast

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import QueuePool

from mailroom.api import deps
from mailroom.database import (
    API_POOL,
    MAX_OVERFLOW_ENV,
    POOL_SIZE_ENV,
    PoolSettings,
    create_database_engine,
    pool_settings_from_env,
)
from mailroom.worker.__main__ import CONCURRENCY
from mailroom.worker.context import WORKER_POOL, worker_database_pool

if TYPE_CHECKING:
    from sqlalchemy import Engine


@pytest.fixture(autouse=True)
def _no_pool_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(POOL_SIZE_ENV, raising=False)
    monkeypatch.delenv(MAX_OVERFLOW_ENV, raising=False)


def test_the_defaults_hold_without_the_environment() -> None:
    assert pool_settings_from_env(API_POOL) == API_POOL
    assert worker_database_pool() == WORKER_POOL


def test_the_environment_sets_size_and_overflow(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(POOL_SIZE_ENV, "3")
    monkeypatch.setenv(MAX_OVERFLOW_ENV, "2")
    assert pool_settings_from_env(API_POOL) == PoolSettings(size=3, overflow=2)
    assert worker_database_pool() == PoolSettings(size=3, overflow=2)


@pytest.mark.parametrize(
    ("name", "value"), [(POOL_SIZE_ENV, "0"), (MAX_OVERFLOW_ENV, "-1"), (POOL_SIZE_ENV, "many")]
)
def test_a_wrong_setting_is_refused(monkeypatch: pytest.MonkeyPatch, name: str, value: str) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValueError):  # noqa: PT011  (int()'s message or ours)
        pool_settings_from_env(API_POOL)


def test_no_engine_overflows_by_default() -> None:
    """A burst past what the shared server has free is refused there: it waits instead."""
    assert API_POOL.overflow == 0
    assert WORKER_POOL.overflow == 0
    engine = create_database_engine("postgresql+psycopg://user@127.0.0.1/none")
    pool = cast("QueuePool", engine.pool)
    assert isinstance(pool, QueuePool)
    assert pool.size() == API_POOL.size
    assert pool._max_overflow == 0  # noqa: SLF001


def test_the_worker_pool_outnumbers_its_jobs() -> None:
    """Each job holds a session while its account store takes one more."""
    assert WORKER_POOL.size + WORKER_POOL.overflow > CONCURRENCY


def test_the_caller_s_lookup_gives_its_connection_back(
    migrated_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The route then does its mail server's work without one of the pool's connections."""
    engine = create_engine(migrated_engine.url, pool_size=1, max_overflow=0)
    user = SimpleNamespace(id=1)

    def looked_up(db: Session, _token: str | None) -> tuple[Any, Any]:
        db.execute(text("SELECT 1"))
        return user, SimpleNamespace()

    monkeypatch.setattr(deps, "seen_session", looked_up)
    request = cast("Any", SimpleNamespace(headers={}))
    try:
        with Session(engine, expire_on_commit=False) as db:
            caller = deps.require_caller(request, db, "cookie")
            assert caller.user is user
            assert not db.in_transaction()
            assert cast("QueuePool", engine.pool).checkedout() == 0
            # The route's own statements take it again.
            assert db.execute(text("SELECT 2")).scalar_one() == 2
    finally:
        engine.dispose()
