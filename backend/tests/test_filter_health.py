"""Filter health suggestions: turn off a filter that acts on nothing, review one whose moves the
user takes back (``docs/requirements/filters.md``, *Suggestions*)."""

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from mailroom.models import (
    AuditRecord,
    Filter,
    FilterRun,
    FilterSuggestion,
    RuleSet,
    SuggestionDismissal,
)
from mailroom.suggestions import engine, health
from tests.test_suggestion_engine import NOW, signal

if TYPE_CHECKING:
    import pytest
    from sqlalchemy.orm import Session

    from mailroom.models import User

TO_SHOPS = {
    "criterion": {"type": "from_is", "args": {"addr": "news@shop.example"}},
    "action": {
        "seq": [{"type": "mark_as_read"}, {"type": "move_to", "args": {"folder": ["Shops"]}}]
    },
}


def filter_of(
    db: Session,
    user: User,
    *,
    edited_days_ago: float = 120,
    ran_days_ago: float | None = 10,
    spec: dict[str, Any] = TO_SHOPS,
) -> int:
    """An enabled filter of an enabled rule set on account 1's INBOX, last edited and last run so
    long ago."""
    rule_set = RuleSet(
        user_id=user.id,
        account_id=1,
        folder=["INBOX"],
        name="Mine",
        trigger="automatic",
        enabled=True,
    )
    db.add(rule_set)
    db.flush()
    row = Filter(
        rule_set_id=rule_set.id,
        position=0,
        name="Shops",
        spec=spec,
        updated_at=NOW - timedelta(days=edited_days_ago),
    )
    db.add(row)
    if ran_days_ago is not None:
        at = NOW - timedelta(days=ran_days_ago)
        db.add(
            FilterRun(
                rule_set_id=rule_set.id,
                account_id=1,
                trigger="automatic",
                dry_run=False,
                started_at=at,
                finished_at=at,
            )
        )
    db.commit()
    return row.id


def moved_by(db: Session, user: User, filter_id: int, days_ago: float, sender: str) -> None:
    """The filter moved a message of ``sender``'s, as the audit trail says."""
    db.add(
        AuditRecord(
            user_id=user.id,
            at=NOW - timedelta(days=days_ago),
            actor="filter",
            action="move to Shops",
            account_id=1,
            result="ok",
            detail={"folder": "INBOX", "filter_id": filter_id, "uid": 1, "from": sender},
        )
    )
    db.commit()


def health_of(db: Session, user: User) -> list[tuple[str, int | None, int]]:
    return [
        (p.kind, p.filter_id, p.agree)
        for p in engine.compute(db, user.id, NOW)
        if p.kind in ("disable", "review")
    ]


def test_a_filter_acting_on_nothing_for_90_days_is_to_turn_off(
    db_session: Session, user: User
) -> None:
    unused = filter_of(db_session, user)
    assert health_of(db_session, user) == [("disable", unused, 0)]


def test_a_filter_that_acted_recently_was_edited_or_never_ran_is_kept(
    db_session: Session, user: User
) -> None:
    acted = filter_of(db_session, user)
    moved_by(db_session, user, acted, 80, "news@shop.example")
    filter_of(db_session, user, edited_days_ago=30)
    filter_of(db_session, user, ran_days_ago=None)
    assert health_of(db_session, user) == []


def test_nothing_is_to_turn_off_where_the_audit_trail_is_kept_less_than_90_days(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    filter_of(db_session, user)
    monkeypatch.setattr(
        health, "instance_settings", lambda _db: SimpleNamespace(audit_retention_days=30)
    )
    assert health_of(db_session, user) == []


def test_a_turn_off_suggestion_goes_once_its_filter_acts(db_session: Session, user: User) -> None:
    unused = filter_of(db_session, user)
    [made] = engine.refresh(db_session, user.id, NOW)
    moved_by(db_session, user, unused, 1, "news@shop.example")

    assert engine.refresh(db_session, user.id, NOW) == []
    assert db_session.get(FilterSuggestion, made) is None


def test_a_dismissed_one_is_not_suggested_again(db_session: Session, user: User) -> None:
    unused = filter_of(db_session, user)
    db_session.add(
        SuggestionDismissal(
            user_id=user.id,
            account_id=1,
            folder="INBOX",
            key_kind="filter",
            key_value=str(unused),
            action="disable",
        )
    )
    db_session.commit()
    assert health_of(db_session, user) == []


def test_a_filter_whose_moves_are_taken_back_is_to_review(db_session: Session, user: User) -> None:
    taken = filter_of(db_session, user, edited_days_ago=10)
    for days in (9, 6, 3):
        moved_by(db_session, user, taken, days, "news@shop.example")
        signal(
            db_session,
            user,
            days - 1,
            uid=days,
            folder="Shops",
            destination="INBOX",
        )

    [(kind, filter_id, agree)] = health_of(db_session, user)
    assert (kind, filter_id, agree) == ("review", taken, 3)
    [kept] = [p for p in engine.compute(db_session, user.id, NOW) if p.kind == "review"]
    assert [e["folder"] for e in kept.evidence] == ["INBOX"] * 3


def test_a_late_or_unrelated_move_is_not_a_take_back(db_session: Session, user: User) -> None:
    taken = filter_of(db_session, user, edited_days_ago=10)
    for days in (20, 15, 12):
        moved_by(db_session, user, taken, days, "news@shop.example")
        # Ten days later: past the week.
        signal(db_session, user, days - 10, uid=days, folder="Shops", destination="INBOX")
    for days in (5, 4, 3):
        moved_by(db_session, user, taken, days, "deals@shop.example")
        # From another folder than the filter's.
        signal(
            db_session,
            user,
            days - 1,
            "deals@shop.example",
            uid=days,
            folder="INBOX",
            destination="Archive",
        )
    assert health_of(db_session, user) == []


def test_the_destination_is_read_through_a_sequence() -> None:
    assert health.destination(TO_SHOPS) == ["Shops"]
    assert health.destination({"action": {"type": "trash"}}) is None
