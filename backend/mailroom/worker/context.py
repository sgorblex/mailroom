"""What the worker's tasks and its IDLE supervisor share: database sessions, and the users'
mailboxes reached through their account stores.

The worker's mail connections are a ``MailPool`` of its own, one connection per account: the IDLE
supervisor leases a user's connections only to look a folder's name up and build its watch, which
then idles on a connection of its own, so the pool logs the looked-up one out once unused; a run
leases them for as long as it runs. Only ``lease`` is used, without the API's gates or deadline.
``close`` it at shutdown.
"""

from __future__ import annotations

import functools
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

from mailroom.accounts.secrets_key import secrets_subkey_from_env
from mailroom.config.internal_mail_hosts import internal_mail_hosts
from mailroom.database import (
    PoolSettings,
    create_database_engine,
    create_session_factory,
    get_sync_database_url,
    pool_settings_from_env,
)
from mailroom.mail.connections import mail_ssl_context
from mailroom.mail.pool import MailPool
from mailroom.push.keys import push_subkey_from_env
from mailroom_core.mail import Timeouts

if TYPE_CHECKING:
    import ssl
    from collections.abc import Iterator

    from sqlalchemy.engine import Engine
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.push.sealed_key import PushSubkey
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.mail import MailConnections
    from mailroom_core.net import InternalHosts

WORKER_TIMEOUTS: Final = Timeouts(connect=15.0, read=120.0, lock=60.0)
"""Nothing waits on the worker for an answer: a reply may take 2 minutes (a search of a large
folder), and a caller waits up to a minute for the account's one connection."""
WORKER_POOL: Final = PoolSettings(size=6)
"""The worker's engine: a job holds a session while its account store opens a connection of its
own, so the pool needs one more than the jobs running at once (``CONCURRENCY``), the IDLE
supervisor's thread and the watches taking one at a time for a moment."""
WORKER_CONNECTIONS_PER_ACCOUNT: Final = 1
"""Runs on one mailbox go one at a time already (their job's lock)."""


def _worker_pool() -> MailPool:
    return MailPool(
        timeouts=WORKER_TIMEOUTS, connections_per_account=WORKER_CONNECTIONS_PER_ACCOUNT
    )


@dataclass(frozen=True, slots=True)
class Mailboxes:
    """The users' accounts as the worker reaches them: a ``mailroom.mail.connections.MailSource``,
    with the worker's pool."""

    engine: Engine
    """The app's database, where mailroom-core keeps the accounts (schema ``core``)."""
    subkey: SecretsSubkey | None
    ssl_context: ssl.SSLContext
    internal_hosts: InternalHosts
    pool: MailPool = field(default_factory=_worker_pool)

    @contextmanager
    def lease(self, user_id: int, revision: int) -> Iterator[MailConnections]:
        """The user's connections from the worker's pool for the block (``MailPool.lease``):
        ``revision`` is their settings' current one."""
        with self.pool.lease(self, user_id, revision) as connections:
            yield connections

    def close(self) -> None:
        """Log every connection of the pool out: once, at shutdown."""
        self.pool.close()


@dataclass(frozen=True, slots=True)
class WorkerContext:
    sessions: sessionmaker[Session]
    mailboxes: Mailboxes
    push_subkey: PushSubkey | None = None
    """What the instance's push key is sealed under (``mailroom.push.keys``), as the API has it."""


def worker_database_pool() -> PoolSettings:
    """``WORKER_POOL``, or what ``MAILROOM_DATABASE_POOL_SIZE`` and
    ``MAILROOM_DATABASE_MAX_OVERFLOW`` set (``pool_settings_from_env``)."""
    return pool_settings_from_env(WORKER_POOL)


@functools.cache
def worker_context() -> WorkerContext:
    """The worker process's context, built from the environment on first use (``DATABASE_URL``,
    the pool's settings, ``MAILROOM_SECRETS_KEY``, ``MAILROOM_MAIL_CA_FILE``,
    ``MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS``)."""
    engine = create_database_engine(get_sync_database_url(), worker_database_pool())
    return WorkerContext(
        sessions=create_session_factory(engine),
        mailboxes=Mailboxes(
            engine, secrets_subkey_from_env(), mail_ssl_context(), internal_mail_hosts()
        ),
        push_subkey=push_subkey_from_env(),
    )
