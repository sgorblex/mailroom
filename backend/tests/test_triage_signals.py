from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import select, update

from mailroom.audit import WEB, AuditTrail, Origin
from mailroom.models import MailIndexFolder, MailIndexMessage, TriageSignal
from mailroom_core.mail import AuditItem

if TYPE_CHECKING:
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User

AGENT = Origin("mcp", "client-1", "42")


def item(uid: int = 7, **changes: object) -> AuditItem:
    fields: dict[str, object] = {
        "account": 1,
        "folder": "INBOX",
        "uid": uid,
        "message_id": f"<m{uid}@shop.example>",
        "sender": "News@Shop.Example",
        "result": "ok",
    }
    return AuditItem(**(fields | changes))  # type: ignore[arg-type]


def signals(db: Session, user_id: int) -> list[TriageSignal]:
    query = select(TriageSignal).where(TriageSignal.user_id == user_id).order_by(TriageSignal.id)
    return list(db.scalars(query))


def test_a_move_is_noted_with_what_a_filter_matches(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    folder = MailIndexFolder(user_id=user.id, account_id=1, path="Receipts", state="ready")
    db_session.add(folder)
    db_session.flush()
    db_session.add(
        MailIndexMessage(
            folder_id=folder.id,
            user_id=user.id,
            uid=3,
            received=datetime(2026, 12, 1, tzinfo=UTC),
            sender=[{"name": "Shop", "address": "news@shop.example"}],
            recipients={"to": [], "cc": []},
            sender_text="",
            to_text="",
            subject="",
            flags=[],
            keywords=[],
            size=1,
            has_attachments=False,
            message_id="<m7@shop.example>",
            list_id="Deals.Shop.Example",
        )
    )
    db_session.commit()

    AuditTrail(sessions, user.id, WEB, "move").notes([item(destination="Receipts")])

    [signal] = signals(db_session, user.id)
    assert (signal.account_id, signal.folder, signal.action, signal.destination) == (
        1,
        "INBOX",
        "move",
        "Receipts",
    )
    assert (signal.sender, signal.domain, signal.list_id) == (
        "news@shop.example",
        "shop.example",
        "deals.shop.example",
    )
    assert (signal.message_id, signal.actor, signal.undone) == ("<m7@shop.example>", "user", False)


def test_trash_junk_and_marks_are_noted_but_not_read_or_failures(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    AuditTrail(sessions, user.id, WEB, "trash").notes([item(1, destination="Trash")])
    AuditTrail(sessions, user.id, WEB, "junk").note(item(2, destination="Junk", junk="spam"))
    AuditTrail(sessions, user.id, WEB, "bulk_flag").notes(
        [item(3, flagged=True), item(4, handled=True), item(5, seen=True)]
    )
    AuditTrail(sessions, user.id, WEB, "move").notes(
        [item(6, destination="Receipts", result="not_found"), item(8, destination="X", sender=None)]
    )
    AuditTrail(sessions, user.id, WEB, "send").note(item(9))

    assert [(s.action, s.destination) for s in signals(db_session, user.id)] == [
        ("trash", None),
        ("junk", None),
        ("star", None),
        ("handled", None),
    ]


def test_a_move_back_takes_the_signal_back(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    AuditTrail(sessions, user.id, WEB, "archive").notes([item(destination="Archive")])
    AuditTrail(sessions, user.id, WEB, "trash").notes([item(8, destination="Trash")])
    AuditTrail(sessions, user.id, WEB, "move").notes(
        [
            item(20, folder="Archive", message_id="<m7@shop.example>", destination="INBOX"),
            item(21, folder="Trash", message_id="<m8@shop.example>", destination="INBOX"),
        ]
    )

    assert [(s.action, s.undone) for s in signals(db_session, user.id)] == [
        ("move", True),
        ("trash", True),
    ]


def test_a_move_into_junk_is_a_spam_report_and_out_of_it_takes_it_back(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    trail = AuditTrail(sessions, user.id, WEB, "move")
    trail.notes([item(destination="Junk", junk="spam")])
    trail.notes(
        [item(20, folder="Junk", message_id="<m7@shop.example>", destination="INBOX", junk="ham")]
    )

    # The move back is not noted on top: it takes the report back, as any move back does.
    assert [(s.action, s.undone) for s in signals(db_session, user.id)] == [("junk", True)]


def test_a_move_back_a_day_later_is_a_move_of_its_own(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    AuditTrail(sessions, user.id, WEB, "archive").notes([item(destination="Archive")])
    db_session.execute(update(TriageSignal).values(at=datetime.now(UTC) - timedelta(days=2)))
    db_session.commit()
    AuditTrail(sessions, user.id, WEB, "move").notes(
        [item(20, folder="Archive", message_id="<m7@shop.example>", destination="INBOX")]
    )

    assert [(s.folder, s.undone) for s in signals(db_session, user.id)] == [
        ("INBOX", False),
        ("Archive", False),
    ]


def test_an_unstar_takes_the_star_back(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    trail = AuditTrail(sessions, user.id, WEB, "flag")
    trail.notes([item(flagged=True), item(8, handled=True)])
    trail.notes([item(flagged=False), item(8, flagged=False)])

    assert [(s.action, s.undone) for s in signals(db_session, user.id)] == [
        ("star", True),
        ("handled", False),
    ]


def test_agents_are_learned_from_only_when_allowed(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    AuditTrail(sessions, user.id, AGENT, "trash").notes([item(1)])
    assert signals(db_session, user.id) == []

    user.learn_from_agents = True
    db_session.commit()
    AuditTrail(sessions, user.id, AGENT, "trash").notes([item(2)])
    assert [s.actor for s in signals(db_session, user.id)] == ["agent"]


def test_nothing_is_noted_while_learning_is_off(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    user.learn_from_triage = False
    user.learn_from_agents = True
    db_session.commit()

    AuditTrail(sessions, user.id, WEB, "trash").notes([item(1)])
    AuditTrail(sessions, user.id, AGENT, "trash").notes([item(2)])

    assert signals(db_session, user.id) == []


def test_the_user_switches_learning_and_forgets(
    user_client: TestClient, db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    assert user_client.get("/api/v1/auth/me").json()["user"]["learn_from_triage"] is True
    AuditTrail(sessions, user.id, WEB, "trash").notes([item(1)])

    changed = user_client.put(
        "/api/v1/auth/me/learning", json={"learn_from_triage": False, "learn_from_agents": True}
    )
    assert changed.status_code == 200
    assert (changed.json()["learn_from_triage"], changed.json()["learn_from_agents"]) == (
        False,
        True,
    )
    assert user_client.delete("/api/v1/auth/me/learning").status_code == 204
    assert signals(db_session, user.id) == []
