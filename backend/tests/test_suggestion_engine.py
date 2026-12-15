from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from mailroom.models import (
    Filter,
    FilterSuggestion,
    MailIndexFolder,
    MailIndexMessage,
    RuleSet,
    SuggestionDismissal,
    TriageSignal,
)
from mailroom.suggestions import engine

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.models import User

NOW = datetime(2026, 12, 14, 12, tzinfo=UTC)


def signal(
    db: Session,
    user: User,
    days_ago: float,
    sender: str = "news@shop.example",
    *,
    action: str = "move",
    destination: str | None = "Receipts",
    uid: int | None = None,
    **changes: Any,
) -> None:
    number = uid if uid is not None else int(days_ago * 100)
    fields: dict[str, Any] = {
        "user_id": user.id,
        "account_id": 1,
        "at": NOW - timedelta(days=days_ago),
        "folder": "INBOX",
        "action": action,
        "destination": destination if action == "move" else None,
        "sender": sender,
        "domain": sender.rpartition("@")[2],
        "message_id": f"<{number}.{sender}>",
        "actor": "user",
    }
    db.add(TriageSignal(**(fields | changes)))
    db.commit()


def left_in_inbox(db: Session, user: User, *senders: str, days_ago: float = 3) -> None:
    folder = MailIndexFolder(user_id=user.id, account_id=1, path="INBOX", state="ready")
    db.add(folder)
    db.flush()
    for uid, sender in enumerate(senders, 1):
        db.add(
            MailIndexMessage(
                folder_id=folder.id,
                user_id=user.id,
                uid=uid,
                received=NOW - timedelta(days=days_ago),
                sender=[{"name": "", "address": sender}],
                recipients={"to": [], "cc": []},
                sender_text=sender,
                to_text="",
                subject="",
                flags=[],
                keywords=[],
                size=1,
                has_attachments=False,
            )
        )
    db.commit()


def proposals(db: Session, user: User) -> list[tuple[str, list[str], str, int, int]]:
    return [
        (p.kind, [f"{k.kind}:{k.value}" for k in p.keys], p.action, p.agree, p.disagree)
        for p in engine.compute(db, user.id, NOW)
    ]


def test_three_moves_on_two_days_propose_a_filter(db_session: Session, user: User) -> None:
    for days in (1, 1.5, 5):
        signal(db_session, user, days)

    [made] = engine.compute(db_session, user.id, NOW)

    assert made.kind == "new"
    assert made.spec == {
        "criterion": {"type": "from_is", "args": {"addr": "news@shop.example"}},
        "action": {"type": "move_to", "args": {"folder": ["Receipts"]}},
    }
    assert (made.agree, made.disagree, made.matching_now) == (3, 0, 0)
    assert [e["folder"] for e in made.evidence] == ["Receipts"] * 3
    assert made.last_at == NOW - timedelta(days=1)


def test_too_few_messages_or_days_propose_nothing(db_session: Session, user: User) -> None:
    signal(db_session, user, 1)
    signal(db_session, user, 3)
    signal(db_session, user, 2, "deals@other.example", uid=1)
    signal(db_session, user, 2.1, "deals@other.example", uid=2)
    signal(db_session, user, 2.2, "deals@other.example", uid=3)
    signal(db_session, user, 40, uid=4)

    assert proposals(db_session, user) == []


def test_mail_left_alone_and_undone_counts_against(db_session: Session, user: User) -> None:
    for days in (1, 2, 3, 4):
        signal(db_session, user, days)
    signal(db_session, user, 5, undone=True)
    assert proposals(db_session, user) == [("new", ["from:news@shop.example"], "move", 4, 1)]

    left_in_inbox(db_session, user, "news@shop.example")
    assert proposals(db_session, user) == []


def test_mail_treated_otherwise_counts_against(db_session: Session, user: User) -> None:
    for days in (1, 2, 3, 4):
        signal(db_session, user, days)
    signal(db_session, user, 5, action="trash")

    assert proposals(db_session, user) == [("new", ["from:news@shop.example"], "move", 4, 1)]


def test_a_list_is_proposed_over_its_senders(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days, list_id="deals.shop.example")

    assert proposals(db_session, user) == [("new", ["list:deals.shop.example"], "move", 3, 0)]


def test_senders_of_one_folder_are_merged(db_session: Session, user: User) -> None:
    for sender in ("a@one.example", "b@two.example"):
        for days in (1, 2, 3):
            signal(db_session, user, days, sender)

    [made] = engine.compute(db_session, user.id, NOW)

    assert made.spec["criterion"] == {
        "type": "from_is_any",
        "args": {"addrs": ["a@one.example", "b@two.example"]},
    }
    assert made.agree == 6


def test_a_domain_stands_for_senders_that_do_not_qualify_alone(
    db_session: Session, user: User
) -> None:
    signal(db_session, user, 1, "a@shop.example")
    signal(db_session, user, 2, "b@shop.example")
    signal(db_session, user, 3, "c@shop.example")

    assert proposals(db_session, user) == [("new", ["domain:shop.example"], "move", 3, 0)]


def test_a_public_provider_is_never_a_domain(db_session: Session, user: User) -> None:
    signal(db_session, user, 1, "a@gmail.com")
    signal(db_session, user, 2, "b@gmail.com")
    signal(db_session, user, 3, "c@gmail.com")

    assert proposals(db_session, user) == []


def _rule_set(db: Session, user: User, spec: dict[str, Any]) -> int:
    rule_set = RuleSet(
        user_id=user.id, account_id=1, folder=["INBOX"], name="Mine", trigger="automatic"
    )
    db.add(rule_set)
    db.flush()
    row = Filter(rule_set_id=rule_set.id, position=0, name="Shops", spec=spec)
    db.add(row)
    db.commit()
    return row.id


def test_a_key_a_filter_names_is_left_out(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
    _rule_set(
        db_session,
        user,
        {
            "criterion": {"not": {"type": "from_is", "args": {"addr": "News@Shop.Example"}}},
            "action": {"type": "no_op", "args": {}},
        },
    )

    assert proposals(db_session, user) == []


def test_a_sender_joins_a_filter_doing_the_same(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
    filter_id = _rule_set(
        db_session,
        user,
        {
            "criterion": {"type": "from_is_any", "args": {"addrs": ["old@shop.example"]}},
            "action": {"type": "move_to", "args": {"folder": ["Receipts"]}},
        },
    )

    [made] = engine.compute(db_session, user.id, NOW)

    assert (made.kind, made.filter_id) == ("extend", filter_id)
    assert made.spec["criterion"]["args"]["addrs"] == ["news@shop.example", "old@shop.example"]


def test_dismissed_keys_are_left_out(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
        signal(db_session, user, days, action="star", uid=int(days) + 50)
    db_session.add(
        SuggestionDismissal(
            user_id=user.id,
            account_id=1,
            folder="INBOX",
            key_kind="from",
            key_value="news@shop.example",
            action="move",
            destination="Receipts",
        )
    )
    db_session.commit()
    assert [p[2] for p in proposals(db_session, user)] == ["star"]

    db_session.add(
        SuggestionDismissal(
            user_id=user.id,
            account_id=1,
            folder="INBOX",
            key_kind="from",
            key_value="news@shop.example",
        )
    )
    db_session.commit()
    assert proposals(db_session, user) == []


def _kept(db: Session, user: User) -> list[FilterSuggestion]:
    query = select(FilterSuggestion).where(FilterSuggestion.user_id == user.id)
    return list(db.scalars(query.order_by(FilterSuggestion.id)))


def test_refresh_keeps_ids_and_drops_what_no_longer_qualifies(
    db_session: Session, user: User
) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)

    [first] = engine.refresh(db_session, user.id, NOW)
    assert engine.refresh(db_session, user.id, NOW) == []
    assert [row.id for row in _kept(db_session, user)] == [first]

    left_in_inbox(db_session, user, "news@shop.example")
    engine.refresh(db_session, user.id, NOW)
    assert _kept(db_session, user) == []


def test_a_sender_joining_a_merged_suggestion_keeps_its_id(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
    [first] = engine.refresh(db_session, user.id, NOW)

    for days in (1.5, 2.5, 3.5):
        signal(db_session, user, days, "deals@other.example")

    assert engine.refresh(db_session, user.id, NOW) == []
    [row] = _kept(db_session, user)
    assert row.id == first
    assert [key["value"] for key in row.keys] == ["deals@other.example", "news@shop.example"]


def test_a_sender_leaving_a_merged_suggestion_keeps_its_id(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
    for days in (26, 27, 28):
        signal(db_session, user, days, "deals@other.example")
    [first] = engine.refresh(db_session, user.id, NOW)

    # Five days on, the second sender's moves are past the 30 days.
    assert engine.refresh(db_session, user.id, NOW + timedelta(days=5)) == []
    [row] = _kept(db_session, user)
    assert row.id == first
    assert [key["value"] for key in row.keys] == ["news@shop.example"]


def test_an_accepted_suggestion_stays(db_session: Session, user: User) -> None:
    for days in (1, 2, 3):
        signal(db_session, user, days)
    [first] = engine.refresh(db_session, user.id, NOW)
    [row] = _kept(db_session, user)
    row.status = "accepted"
    db_session.commit()

    assert engine.refresh(db_session, user.id, NOW) == []
    assert [(r.id, r.status) for r in _kept(db_session, user)] == [(first, "accepted")]


def test_a_new_suggestion_is_announced_by_its_id() -> None:
    from mailroom.mail.events import IndexNote, SuggestionNote

    note = SuggestionNote.parse('{"user_id": 4, "suggestion": 9}')
    assert note == SuggestionNote(user_id=4, suggestion=9)
    assert SuggestionNote.parse('{"user_id": 4, "account_id": 1, "folder_id": 2}') is None
    assert IndexNote.parse('{"user_id": 4, "suggestion": 9}') is None


def test_the_night_forgets_old_signals_and_names_who_learns(
    db_session: Session, user: User, admin: User
) -> None:
    from mailroom.suggestions.signals import nightly

    signal(db_session, user, 1)
    signal(db_session, user, 120, uid=5)
    signal(db_session, admin, 1)
    admin.learn_from_triage = False
    db_session.commit()

    assert nightly(db_session, NOW) == [user.id]
    db_session.commit()
    kept = db_session.scalars(select(TriageSignal.at).where(TriageSignal.user_id == user.id))
    assert list(kept) == [NOW - timedelta(days=1)]
