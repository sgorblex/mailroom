"""What an admin sees of how the instance is doing: the worker, its queue, the held sends and
snoozes, the accounts that fail and the database, with what needs attention.
Specification: ``docs/requirements/operations.md``, *Health*.

Of other users' mail it says only which account fails, why and since when: never an address, a
folder's name, a subject or a sender."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from pydantic import BaseModel
from sqlalchemy import func, select, text

from mailroom.accounts.store import core_user_id, every_account
from mailroom.mail.connections import PASSWORD_MISSING
from mailroom.models import MailIndexFolder, ScheduledSend, Snooze, User
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.index import OUT_OF_REACH

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy import ColumnElement
    from sqlalchemy.engine import Row
    from sqlalchemy.orm import InstrumentedAttribute, Session

    from mailroom.config.features import Features

HEARTBEAT: Final = timedelta(seconds=30)
"""A worker that gave no sign of life for longer is stopped: it gives one every 10 seconds."""
LATE: Final = timedelta(minutes=10)
"""A job waiting, or a held send or a snooze overdue, for longer needs attention."""
FAILURES: Final = timedelta(hours=24)
"""How far back failed jobs count."""
CONNECTIONS: Final = 0.8
"""The share of the server's connections in use past which it needs attention."""

Problem = Literal[
    "worker_stopped",
    "queue_late",
    "jobs_failed",
    "sends_late",
    "snoozes_late",
    "accounts_failing",
    "connections_high",
]


class WorkerHealth(BaseModel):
    needed: bool
    """Whether the instance's features need one at all (the mail client and the filters do)."""
    running: bool
    last_finished_at: datetime | None
    """When it last finished a job, of those still kept."""


class FailedJobs(BaseModel):
    task: str
    count: int


class QueueHealth(BaseModel):
    waiting: int
    """Jobs whose time has come and that no worker took yet."""
    waiting_since: datetime | None
    """Since when the one waiting longest does."""
    running: int
    failed: list[FailedJobs]
    """Of the last ``FAILURES``, by task, the most first."""


class Waiting(BaseModel):
    count: int
    late: int
    """Those more than ``LATE`` past their time."""


class FailingAccount(BaseModel):
    username: str
    name: str | None
    """None for an account without a name, which goes by its address elsewhere."""
    reason: str
    """The code every folder of the account fails with, or ``folders``: only some of them do."""
    last_synced_at: datetime | None


class DatabaseHealth(BaseModel):
    size_bytes: int
    connections: int
    """In use on the whole server, by every database it has."""
    max_connections: int


class InstanceHealth(BaseModel):
    checked_at: datetime
    problems: list[Problem]
    worker: WorkerHealth
    queue: QueueHealth
    sends: Waiting
    """The held sends."""
    snoozes: Waiting
    accounts: list[FailingAccount]
    """The failing ones alone."""
    database: DatabaseHealth


def instance_health(db: Session, features: Features, now: datetime) -> InstanceHealth:
    needed = features.mail or features.filters
    worker = _worker(db, now, needed=needed)
    queue = _queue(db, now)
    sends = _waiting(db, ScheduledSend.send_at, now, ScheduledSend.state == "held")
    snoozes = _waiting(db, Snooze.until, now)
    accounts = _failing_accounts(db, indexed=features.mail)
    database = _database(db)
    found: dict[Problem, bool] = {
        "worker_stopped": needed and not worker.running,
        "queue_late": queue.waiting_since is not None and queue.waiting_since < now - LATE,
        "jobs_failed": bool(queue.failed),
        "sends_late": sends.late > 0,
        "snoozes_late": snoozes.late > 0,
        "accounts_failing": bool(accounts),
        "connections_high": database.connections > CONNECTIONS * database.max_connections,
    }
    return InstanceHealth(
        checked_at=now,
        problems=[problem for problem, there in found.items() if there],
        worker=worker,
        queue=queue,
        sends=sends,
        snoozes=snoozes,
        accounts=accounts,
        database=database,
    )


def _rows(db: Session, sql: str, **values: object) -> Sequence[Row[Any]]:
    """The rows of ``sql``, where ``{jobs}`` stands for procrastinate's schema."""
    return db.execute(text(sql.format(jobs=PROCRASTINATE_SCHEMA)), values).all()


def _worker(db: Session, now: datetime, *, needed: bool) -> WorkerHealth:
    (alive,) = _rows(
        db,
        "SELECT count(*) AS workers FROM {jobs}.procrastinate_workers"
        " WHERE last_heartbeat > :since",
        since=now - HEARTBEAT,
    )
    finished = _rows(
        db,
        "SELECT at FROM {jobs}.procrastinate_events WHERE type IN ('succeeded', 'failed')"
        " ORDER BY id DESC LIMIT 1",
    )
    return WorkerHealth(
        needed=needed,
        running=alive.workers > 0,
        last_finished_at=finished[0].at if finished else None,
    )


def _queue(db: Session, now: datetime) -> QueueHealth:
    (todo,) = _rows(
        db,
        # A job waits from its time or, put back in the queue since (a retry), from then.
        "SELECT count(*) AS waiting, min(greatest(job.scheduled_at, queued.at)) AS since"
        " FROM {jobs}.procrastinate_jobs AS job LEFT JOIN LATERAL ("
        "  SELECT max(event.at) AS at FROM {jobs}.procrastinate_events AS event"
        "  WHERE event.job_id = job.id AND event.type <> 'scheduled') AS queued ON true"
        " WHERE job.status = 'todo' AND (job.scheduled_at IS NULL OR job.scheduled_at <= :now)",
        now=now,
    )
    (doing,) = _rows(
        db, "SELECT count(*) AS jobs FROM {jobs}.procrastinate_jobs WHERE status = 'doing'"
    )
    failed = _rows(
        db,
        "SELECT job.task_name AS task, count(DISTINCT job.id) AS jobs"
        " FROM {jobs}.procrastinate_jobs AS job"
        " JOIN {jobs}.procrastinate_events AS event ON event.job_id = job.id"
        " WHERE job.status = 'failed' AND event.type = 'failed' AND event.at >= :since"
        " GROUP BY job.task_name ORDER BY jobs DESC, task",
        since=now - FAILURES,
    )
    return QueueHealth(
        waiting=todo.waiting,
        waiting_since=todo.since,
        running=doing.jobs,
        failed=[FailedJobs(task=row.task, count=row.jobs) for row in failed],
    )


def _waiting(
    db: Session, due: InstrumentedAttribute[datetime], now: datetime, *wanted: ColumnElement[bool]
) -> Waiting:
    row = db.execute(
        select(func.count().label("waiting"), func.count().filter(due < now - LATE).label("late"))
        .where(*wanted)
        .select_from(due.class_)
    ).one()
    return Waiting(count=row.waiting, late=row.late)


def _failing_accounts(db: Session, *, indexed: bool) -> list[FailingAccount]:
    """The accounts that cannot log in for want of a stored secret and, where the mail client
    keeps their index (``indexed``), those whose folders fail to sync."""
    errors: dict[tuple[str, int], set[str]] = {}
    every_folder_fails: set[tuple[str, int]] = set()
    synced: dict[tuple[str, int], datetime | None] = {}
    if indexed:
        folders = db.execute(
            select(
                MailIndexFolder.user_id,
                MailIndexFolder.account_id,
                func.array_agg(MailIndexFolder.error.distinct())
                .filter(MailIndexFolder.state == "failed")
                .label("errors"),
                func.max(MailIndexFolder.last_synced_at).label("synced"),
                func.bool_and(MailIndexFolder.state == "failed").label("all_failed"),
            )
            .where(MailIndexFolder.enabled)
            .group_by(MailIndexFolder.user_id, MailIndexFolder.account_id)
        )
        for row in folders:
            key = (core_user_id(row.user_id), row.account_id)
            synced[key] = row.synced
            if row.errors:
                errors[key] = {error for error in row.errors if error is not None}
            if row.all_failed:
                every_folder_fails.add(key)

    failing = []
    users = db.execute(select(User.id, User.username))
    usernames = {core_user_id(row.id): row.username for row in users}
    for account in every_account(db):
        username = usernames.get(account.user_id)
        key = (account.user_id, account.account_id)
        if username is None or (account.has_secret and key not in errors):
            continue
        reasons = errors.get(key, set())
        shared = key in every_folder_fails and len(reasons) == 1 and reasons <= OUT_OF_REACH
        reason = next(iter(reasons)) if shared else "folders"
        failing.append(
            FailingAccount(
                username=username,
                name=account.name,
                reason=reason if account.has_secret else PASSWORD_MISSING,
                last_synced_at=synced.get(key),
            )
        )
    return sorted(failing, key=lambda each: (each.username, each.name or ""))


def _database(db: Session) -> DatabaseHealth:
    (row,) = _rows(
        db,
        "SELECT pg_database_size(current_database()) AS size,"
        " (SELECT sum(numbackends) FROM pg_stat_database) AS connections,"
        " current_setting('max_connections')::int AS allowed",
    )
    return DatabaseHealth(
        size_bytes=row.size, connections=int(row.connections), max_connections=row.allowed
    )
