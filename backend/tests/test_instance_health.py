from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import text

from mailroom.config.features import Features
from mailroom.instance_health import LATE, instance_health
from mailroom.models import MailIndexFolder, ScheduledSend, Snooze
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom_core.store import SecretChanges, write_settings

if TYPE_CHECKING:
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import User

NOW = datetime(2026, 12, 11, 12, tzinfo=UTC)
"""For what calls ``instance_health`` itself; through the API, the time is the real one."""
EVERYTHING = Features(mail=True, mcp=True, filters=True)


def _job(db: Session, task: str, status: str, *events: tuple[str, datetime]) -> None:
    db.execute(text(f"SET LOCAL search_path TO {PROCRASTINATE_SCHEMA}"))
    job_id = db.execute(
        text(
            "INSERT INTO procrastinate_jobs (queue_name, task_name, status)"
            " VALUES ('default', :task, CAST(:status AS procrastinate_job_status)) RETURNING id"
        ),
        {"task": task, "status": status},
    ).scalar_one()
    db.execute(text("DELETE FROM procrastinate_events WHERE job_id = :id"), {"id": job_id})
    for kind, at in events:
        db.execute(
            text(
                "INSERT INTO procrastinate_events (job_id, type, at)"
                " VALUES (:id, CAST(:kind AS procrastinate_job_event_type), :at)"
            ),
            {"id": job_id, "kind": kind, "at": at},
        )
    db.execute(text("RESET search_path"))


def _heartbeat(db: Session, at: datetime) -> None:
    db.execute(
        text(
            f"INSERT INTO {PROCRASTINATE_SCHEMA}.procrastinate_workers (last_heartbeat) VALUES (:at)"
        ),
        {"at": at},
    )


def _accounts(db: Session, user: User, *accounts: dict[str, Any], secrets: tuple[int, ...]) -> None:
    sealed = SecretChanges(set=dict.fromkeys(secrets, b"sealed"))
    write_settings(db.connection(), str(user.id), {"account": list(accounts)}, 0, sealed, NOW)


@pytest.mark.usefixtures("admin")
def test_only_admins_see_it(user_client: TestClient) -> None:
    assert user_client.get("/api/v1/admin/health").status_code == 403


def test_all_is_well_with_a_worker_alive_and_nothing_late(
    admin_client: TestClient, db_session: Session
) -> None:
    now = datetime.now(UTC)
    _heartbeat(db_session, now - timedelta(seconds=5))
    _job(
        db_session,
        "sync_account",
        "succeeded",
        ("deferred", now - timedelta(minutes=2)),
        ("succeeded", now - timedelta(minutes=1)),
    )
    db_session.commit()
    health = admin_client.get("/api/v1/admin/health").json()
    assert health["problems"] == []
    assert health["worker"]["running"] is True
    assert health["worker"]["last_finished_at"] is not None
    assert health["queue"] == {"waiting": 0, "waiting_since": None, "running": 0, "failed": []}
    assert health["accounts"] == []
    database = health["database"]
    assert database["size_bytes"] > 0
    assert 1 <= database["connections"] <= database["max_connections"]


def test_a_stopped_worker_matters_only_where_one_is_needed(db_session: Session) -> None:
    _heartbeat(db_session, NOW - timedelta(minutes=1))
    db_session.commit()
    stopped = instance_health(db_session, EVERYTHING, NOW)
    assert (stopped.worker.running, stopped.problems) == (False, ["worker_stopped"])
    without = instance_health(db_session, Features(mail=False, mcp=True, filters=False), NOW)
    assert (without.worker.needed, without.problems) == (False, [])


def test_the_queue_says_what_waits_runs_and_failed(db_session: Session) -> None:
    _heartbeat(db_session, NOW)
    waited = NOW - LATE - timedelta(minutes=1)
    _job(db_session, "sync_folder", "todo", ("deferred", waited))
    # Put back in the queue a minute ago: it waits from then.
    _job(
        db_session,
        "send_push",
        "todo",
        ("deferred", waited),
        ("deferred_for_retry", NOW - timedelta(minutes=1)),
    )
    _job(db_session, "run_rule_set", "doing", ("deferred", NOW), ("started", NOW))
    for at in (NOW - timedelta(hours=1), NOW - timedelta(hours=2), NOW - timedelta(days=2)):
        _job(db_session, "send_push", "failed", ("deferred", at), ("failed", at))
    _job(db_session, "vacation_reply", "failed", ("deferred", NOW), ("failed", NOW))
    db_session.commit()
    health = instance_health(db_session, EVERYTHING, NOW)
    assert (health.queue.waiting, health.queue.waiting_since, health.queue.running) == (
        2,
        waited,
        1,
    )
    assert [(each.task, each.count) for each in health.queue.failed] == [
        ("send_push", 2),
        ("vacation_reply", 1),
    ]
    assert health.problems == ["queue_late", "jobs_failed"]


def test_held_sends_and_snoozes_late(db_session: Session, user: User) -> None:
    _heartbeat(db_session, NOW)
    for minutes, state in ((-11, "held"), (-5, "held"), (30, "held"), (-60, "failed")):
        db_session.add(
            ScheduledSend(
                user_id=user.id,
                account_id=1,
                ref=f"r{minutes}",
                send_key=f"k{minutes}",
                via="web",
                send_at=NOW + timedelta(minutes=minutes),
                state=state,
            )
        )
    db_session.add(
        Snooze(
            user_id=user.id,
            account_id=1,
            via="web",
            message_id="<a@example.org>",
            size=1,
            folder="INBOX",
            snoozed="Snoozed",
            until=NOW + timedelta(hours=1),
        )
    )
    db_session.commit()
    health = instance_health(db_session, EVERYTHING, NOW)
    assert (health.sends.count, health.sends.late) == (3, 1)
    assert (health.snoozes.count, health.snoozes.late) == (1, 0)
    assert health.problems == ["sends_late"]


def test_failing_accounts_by_name_and_reason_never_by_address(
    admin_client: TestClient, db_session: Session, user: User
) -> None:
    now = datetime.now(UTC)
    _heartbeat(db_session, now)
    synced = now - timedelta(hours=3)
    _accounts(
        db_session,
        user,
        {"id": 1, "name": "Work", "login": "alice@work.example"},
        {"id": 2, "login": "alice@home.example"},
        {"id": 3, "name": "Fine", "login": "alice@fine.example"},
        {"id": 4, "name": "Odd folder", "login": "alice@odd.example"},
        {"id": 5, "name": "Slow folder", "login": "alice@slow.example"},
        secrets=(1, 3, 4, 5),
    )
    for account_id, path, state, error in (
        (1, "INBOX", "failed", "auth_failed"),
        (1, "Secret plans", "failed", "auth_failed"),
        (3, "INBOX", "ready", None),
        (4, "INBOX", "ready", None),
        (4, "Archive", "failed", "folder_missing"),
        # One folder's time-out says nothing of the server: the others sync.
        (5, "INBOX", "ready", None),
        (5, "Archive", "failed", "timeout"),
    ):
        db_session.add(
            MailIndexFolder(
                user_id=user.id,
                account_id=account_id,
                path=path,
                state=state,
                error=error,
                last_synced_at=synced,
            )
        )
    db_session.commit()
    response = admin_client.get("/api/v1/admin/health")
    accounts = response.json()["accounts"]
    assert [(each["name"], each["reason"]) for each in accounts] == [
        (None, "password_missing"),
        ("Odd folder", "folders"),
        ("Slow folder", "folders"),
        ("Work", "auth_failed"),
    ]
    assert {each["username"] for each in accounts} == {user.username}
    assert accounts[3]["last_synced_at"] is not None
    assert "example" not in response.text
    assert "Secret plans" not in response.text
    assert response.json()["problems"] == ["accounts_failing"]
