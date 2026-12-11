"""Deleting the jobs that ended a while ago: procrastinate keeps every job it ever ran otherwise,
and the mail index alone queues several per account every 5 minutes.
procrastinate's own ``remove_old_jobs`` is synchronous and deletes in one statement, hence this.
Specification: ``docs/requirements/operations.md``, *Finished jobs*."""

from __future__ import annotations

import time
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import text

from mailroom.worker.app import procrastinate_sql

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy.engine import CursorResult
    from sqlalchemy.orm import Session

KEPT: Final = timedelta(days=7)
"""How long a job is kept once it ended."""
BATCH: Final = 2000
"""The jobs deleted in one transaction."""
TIME_LIMIT: Final = 20.0
"""Seconds after which a cleanup starts no more batches: the next hourly one goes on."""

_ENDED: Final = "('succeeded', 'failed', 'cancelled', 'aborted')"
_DELETE: Final = text(
    f"DELETE FROM procrastinate_jobs WHERE status IN {_ENDED} AND id IN ("
    f" SELECT job.id FROM procrastinate_jobs AS job WHERE job.status IN {_ENDED}"
    " AND NOT EXISTS (SELECT FROM procrastinate_events AS event"
    "  WHERE event.job_id = job.id AND event.at >= :ended_before)"
    " ORDER BY job.id LIMIT :batch)"
)
"""Its events go with a job (``ON DELETE CASCADE``); ``ORDER BY id`` finds the oldest first. The
outer ``status`` test holds against a job retried meanwhile."""


def delete_old_jobs(db: Session, now: datetime, *, batch: int = BATCH) -> int:
    """Delete the jobs that ended before ``KEPT`` ago, a ``batch`` at a time until ``TIME_LIMIT``;
    how many. Commits ``db`` after each batch."""
    until = time.monotonic() + TIME_LIMIT
    deleted = 0
    while True:
        # procrastinate's delete trigger names its tables unqualified, as does _DELETE.
        with procrastinate_sql(db):
            result = db.execute(_DELETE, {"ended_before": now - KEPT, "batch": batch})
        gone = cast("CursorResult[Any]", result).rowcount
        db.commit()
        deleted += gone
        if gone < batch or time.monotonic() >= until:
            return deleted
