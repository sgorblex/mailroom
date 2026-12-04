from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Final

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine


def _repository_root() -> Path:
    return Path(__file__).resolve().parents[2]


def load_local_environment() -> None:
    env_file = _repository_root() / ".env"
    if env_file.is_file():
        load_dotenv(env_file)


def normalize_sync_database_url(raw: str) -> str:
    """Rewrite a bare ``postgresql://`` URL to explicitly request the psycopg (v3) driver."""
    if raw.startswith("postgresql://"):
        return f"postgresql+psycopg://{raw.removeprefix('postgresql://')}"
    return raw


def libpq_database_url(database_url: str) -> str:
    """A database URL as libpq (psycopg itself) takes it: without SQLAlchemy's ``+psycopg``."""
    if database_url.startswith("postgresql+psycopg://"):
        return f"postgresql://{database_url.removeprefix('postgresql+psycopg://')}"
    return database_url


def get_sync_database_url() -> str:
    load_local_environment()
    raw = os.environ.get("DATABASE_URL", "").strip()
    if not raw:
        message = (
            "DATABASE_URL is not set. Copy .env.example to .env at the repository root "
            "and adjust values, or export DATABASE_URL for this shell."
        )
        raise RuntimeError(message)
    return normalize_sync_database_url(raw)


POOL_SIZE_ENV: Final = "MAILROOM_DATABASE_POOL_SIZE"
MAX_OVERFLOW_ENV: Final = "MAILROOM_DATABASE_MAX_OVERFLOW"


@dataclass(frozen=True, slots=True)
class PoolSettings:
    """An engine's connections: ``size`` kept open once opened, and ``overflow`` more opened for
    a burst and closed again after it. The PostgreSQL server is shared with other apps, under one
    ``max_connections``: a burst past what is free is refused there, so the default is no
    overflow, a burst waiting for a pooled connection instead."""

    size: int
    overflow: int = 0


API_POOL: Final = PoolSettings(size=8)
"""The API's engine. A request takes one connection at a time but for a few routes, which hold
one while their service opens another."""


def pool_settings_from_env(default: PoolSettings) -> PoolSettings:
    """``default`` with ``MAILROOM_DATABASE_POOL_SIZE`` and ``MAILROOM_DATABASE_MAX_OVERFLOW``
    in place of its values where set; raises ``ValueError`` for a value that is not a whole
    number, a size under 1 or a negative overflow."""
    size = int(os.environ.get(POOL_SIZE_ENV, str(default.size)))
    overflow = int(os.environ.get(MAX_OVERFLOW_ENV, str(default.overflow)))
    if size < 1 or overflow < 0:
        message = f"{POOL_SIZE_ENV} must be at least 1 and {MAX_OVERFLOW_ENV} at least 0"
        raise ValueError(message)
    return PoolSettings(size=size, overflow=overflow)


def create_database_engine(url: str, pool: PoolSettings = API_POOL) -> Engine:
    # A failed statement's error text would otherwise quote its parameters: account settings,
    # sealed secrets, report contents.
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_size=pool.size,
        max_overflow=pool.overflow,
        hide_parameters=True,
    )


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(
        bind=engine,
        autoflush=False,
        expire_on_commit=False,
    )


def release_connection(db: Session) -> None:
    """End ``db``'s transaction, its connection back in the pool until the session's next
    statement: once a request's reads are done, before it waits on a mail server or takes
    another connection (the app context's store, a session of its own), not to hold one of the
    pool's meanwhile. A commit, which leaves what was read loaded (``expire_on_commit`` is off),
    where a rollback would expire it; only for a session whose writes, if any, are meant to be
    committed."""
    db.commit()
