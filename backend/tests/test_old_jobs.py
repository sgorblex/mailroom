from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import text

from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.old_jobs import KEPT, delete_old_jobs

if TYPE_CHECKING:
    import pytest
    from sqlalchemy.orm import Session

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)


def _job(db: Session, status: str, at: datetime) -> int:
    """A job in ``status`` since ``at``, its last event's time."""
    db.execute(text(f"SET LOCAL search_path TO {PROCRASTINATE_SCHEMA}"))
    job_id = db.execute(
        text(
            "INSERT INTO procrastinate_jobs (queue_name, task_name, status)"
            " VALUES ('default', 'ping', CAST(:status AS procrastinate_job_status)) RETURNING id"
        ),
        {"status": status},
    ).scalar_one()
    db.execute(text("DELETE FROM procrastinate_events WHERE job_id = :id"), {"id": job_id})
    db.execute(
        text("INSERT INTO procrastinate_events (job_id, type, at) VALUES (:id, 'deferred', :at)"),
        {"id": job_id, "at": at},
    )
    db.commit()
    return job_id


def _left(db: Session, jobs: set[int]) -> set[int]:
    """Which of ``jobs`` are still there: other tests may leave jobs of their own."""
    table = f"{PROCRASTINATE_SCHEMA}.procrastinate_jobs"
    return set(
        db.scalars(text(f"SELECT id FROM {table} WHERE id = ANY(:ids)"), {"ids": list(jobs)})
    )


def _events(db: Session, jobs: set[int]) -> set[int]:
    table = f"{PROCRASTINATE_SCHEMA}.procrastinate_events"
    query = text(f"SELECT job_id FROM {table} WHERE job_id = ANY(:ids)")
    return set(db.scalars(query, {"ids": list(jobs)}))


def test_only_jobs_that_ended_long_ago_go(db_session: Session) -> None:
    old, lately = NOW - KEPT - timedelta(minutes=1), NOW - KEPT + timedelta(minutes=1)
    gone = {
        _job(db_session, status, old) for status in ("succeeded", "failed", "cancelled", "aborted")
    }
    kept = {
        _job(db_session, "todo", old),
        _job(db_session, "doing", old),
        _job(db_session, "succeeded", lately),
        _job(db_session, "failed", lately),
    }

    assert delete_old_jobs(db_session, NOW) >= 4
    assert _left(db_session, gone | kept) == kept
    assert _events(db_session, gone | kept) == kept


def test_a_periodic_jobs_record_outlives_it(db_session: Session) -> None:
    """The record of a periodic task's last queueing is what keeps it from being queued twice."""
    job_id = _job(db_session, "succeeded", NOW - KEPT - timedelta(days=1))
    table = f"{PROCRASTINATE_SCHEMA}.procrastinate_periodic_defers"
    db_session.execute(
        text(f"INSERT INTO {table} (task_name, defer_timestamp, job_id) VALUES ('ping', 1, :id)"),
        {"id": job_id},
    )
    db_session.commit()

    delete_old_jobs(db_session, NOW)
    left = text(f"SELECT defer_timestamp, job_id FROM {table} WHERE task_name = 'ping'")
    assert db_session.execute(left).all() == [(1, None)]


def test_a_backlog_goes_in_batches(db_session: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    jobs = {_job(db_session, "succeeded", NOW - KEPT - timedelta(days=1)) for _ in range(5)}
    with monkeypatch.context() as patch:
        patch.setattr("mailroom.worker.old_jobs.TIME_LIMIT", 0.0)
        assert delete_old_jobs(db_session, NOW, batch=2) == 2
    delete_old_jobs(db_session, NOW, batch=2)
    assert _left(db_session, jobs) == set()
