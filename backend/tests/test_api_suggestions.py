from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from mailroom.errors import Refusal
from mailroom.filters import service as filters_service
from mailroom.models import Filter, FilterSuggestion, RuleSet, SuggestionDismissal
from mailroom.suggestions import engine, service
from mailroom_core import mail as core
from tests.test_filter_runner import add_account
from tests.test_suggestion_engine import NOW, signal

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User

LISTED = [core.Folder(path, "/", None, ()) for path in ("INBOX", "Shops", "Shops/Receipts")]


@pytest.fixture
def proposed(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    application: FastAPI,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[int, int]:
    """An account, and a suggestion of moving news@shop.example's mail to Shops/Receipts."""
    monkeypatch.setattr(application.state, "session_maker", sessions)
    monkeypatch.setattr(filters_service.mail_service, "folders", lambda *_, **__: LISTED)
    account = add_account(user_client)
    for days in (1, 2, 3):
        signal(db_session, user, days, account_id=account, destination="Shops/Receipts")
    [made] = engine.refresh(db_session, user.id, NOW)
    return account, made


def test_suggestions_are_listed_with_their_evidence(
    user_client: TestClient, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    response = user_client.get("/api/v1/suggestions")

    assert response.headers["cache-control"] == "private, no-store"
    [listed] = response.json()
    assert (listed["id"], listed["kind"], listed["account_id"]) == (made, "new", account)
    assert listed["keys"] == [{"kind": "from", "value": "news@shop.example"}]
    assert (listed["action"], listed["destination"]) == ("move", "Shops/Receipts")
    assert (listed["agree"], listed["disagree"], listed["offered"]) == (3, 0, False)
    assert [e["sender"] for e in listed["evidence"]] == ["news@shop.example"] * 3
    assert listed["name"] == "Mail from news@shop.example"


def test_one_suggestion_has_the_folder_as_the_server_splits_it(
    user_client: TestClient, proposed: tuple[int, int]
) -> None:
    _, made = proposed
    one = user_client.get(f"/api/v1/suggestions/{made}").json()
    assert one["spec"]["action"] == {"type": "move_to", "args": {"folder": ["Shops", "Receipts"]}}
    assert one["folder_path"] == ["INBOX"]
    assert user_client.get("/api/v1/suggestions").json()[0]["folder_path"] is None


def test_accepting_adds_the_filter_to_a_new_disabled_rule_set(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    response = user_client.post(f"/api/v1/suggestions/{made}/accept", json={})
    assert response.status_code == 200, response.json()
    accepted = response.json()

    rule_set = db_session.get(RuleSet, accepted["rule_set_id"])
    assert rule_set is not None
    assert (rule_set.account_id, rule_set.folder, rule_set.trigger, rule_set.enabled) == (
        account,
        ["INBOX"],
        "automatic",
        False,
    )
    added = db_session.get(Filter, accepted["filter_id"])
    assert added is not None
    assert added.spec["action"]["args"]["folder"] == ["Shops", "Receipts"]
    row = db_session.get(FilterSuggestion, made)
    assert row is not None
    assert (row.status, row.filter_id) == ("accepted", added.id)
    assert user_client.get("/api/v1/suggestions").json() == []


def test_accepting_into_a_rule_set_of_another_folder_is_refused(
    user_client: TestClient, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    body = {"name": "Shops", "folder": ["Shops"], "trigger": "manual"}
    other = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]

    response = user_client.post(f"/api/v1/suggestions/{made}/accept", json={"rule_set_id": other})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "wrong_rule_set"


def test_the_web_editor_marks_its_filter_accepted(
    user_client: TestClient, db_session: Session, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    body = {"name": "Inbox", "folder": ["INBOX"], "trigger": "automatic"}
    rule_set = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    spec = user_client.get(f"/api/v1/suggestions/{made}").json()["spec"]
    added = user_client.post(
        f"/api/v1/rule-sets/{rule_set}/filters", json={"name": "Shop", "spec": spec}
    ).json()["id"]

    path = f"/api/v1/suggestions/{made}/accepted"
    assert user_client.post(path, json={"filter_id": added}).status_code == 204
    assert user_client.post(path, json={"filter_id": added}).status_code == 404


def test_dismissing_remembers_the_key(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    _, made = proposed
    path = f"/api/v1/suggestions/{made}/dismiss"
    assert user_client.post(path, json={"every_action": True}).status_code == 204

    [dismissal] = db_session.scalars(select(SuggestionDismissal)).all()
    assert (dismissal.key_kind, dismissal.key_value, dismissal.action) == (
        "from",
        "news@shop.example",
        None,
    )
    assert engine.refresh(db_session, user.id, NOW) == []
    assert user_client.get("/api/v1/suggestions").json() == []


def test_an_offered_suggestion_says_so(user_client: TestClient, proposed: tuple[int, int]) -> None:
    _, made = proposed
    path = f"/api/v1/suggestions/{made}/offered"
    assert user_client.post(path).json() == {"claimed": True}
    assert user_client.post(path).json() == {"claimed": False}
    assert user_client.get(f"/api/v1/suggestions/{made}").json()["offered"] is True


def test_another_users_suggestion_is_not_found(
    user_client: TestClient, db_session: Session, admin: User, proposed: tuple[int, int]
) -> None:
    for days in (1, 2, 3):
        signal(db_session, admin, days, "other@shop.example")
    [theirs] = engine.refresh(db_session, admin.id, NOW)

    assert user_client.get(f"/api/v1/suggestions/{theirs}").status_code == 404
    assert user_client.post(f"/api/v1/suggestions/{theirs}/dismiss", json={}).status_code == 404


def test_a_suggestion_beyond_the_callers_reach_is_not_found(
    db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    other = [account + 1]

    assert service.suggestions(db_session, user.id, other) == []
    with pytest.raises(Refusal):
        service.dismiss(db_session, user.id, made, other)
    service.dismiss(db_session, user.id, made, [account])


def test_the_web_editor_marks_it_accepted_only_by_a_filter_on_its_folder(
    user_client: TestClient, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    body = {"name": "Shops", "folder": ["Shops"], "trigger": "manual"}
    rule_set = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    spec = user_client.get(f"/api/v1/suggestions/{made}").json()["spec"]
    added = user_client.post(
        f"/api/v1/rule-sets/{rule_set}/filters", json={"name": "Shop", "spec": spec}
    ).json()["id"]

    response = user_client.post(f"/api/v1/suggestions/{made}/accepted", json={"filter_id": added})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "wrong_rule_set"


def test_extending_adds_the_senders_to_the_filter_as_it_is_now(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, _ = proposed
    body = {"name": "Inbox", "folder": ["INBOX"], "trigger": "automatic"}
    rule_set = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    action = {"type": "move_to", "args": {"folder": ["Shops"]}}
    then = {"criterion": {"type": "from_is_any", "args": {"addrs": ["a@shop.example"]}}}
    added = user_client.post(
        f"/api/v1/rule-sets/{rule_set}/filters",
        json={"name": "Shops", "spec": then | {"action": action}},
    ).json()["id"]
    extend = FilterSuggestion(
        user_id=user.id,
        account_id=account,
        folder="INBOX",
        kind="extend",
        filter_id=added,
        keys=[{"kind": "from", "value": "b@shop.example"}],
        action="move",
        destination="Shops",
        spec=then | {"action": action},
        fingerprint="extend",
        agree=3,
        disagree=0,
        evidence=[],
    )
    db_session.add(extend)
    db_session.commit()
    # The user edits the filter after the suggestion was computed.
    edited = {
        "criterion": {"type": "from_is_any", "args": {"addrs": ["a@shop.example", "c@x.example"]}}
    }
    user_client.patch(f"/api/v1/filters/{added}", json={"spec": edited | {"action": action}})

    response = user_client.post(f"/api/v1/suggestions/{extend.id}/accept", json={})

    assert response.status_code == 200, response.json()
    db_session.expire_all()
    kept = db_session.get(Filter, added)
    assert kept is not None
    assert kept.spec["criterion"]["args"]["addrs"] == [
        "a@shop.example",
        "b@shop.example",
        "c@x.example",
    ]


def test_a_refused_filter_leaves_no_new_rule_set_behind(
    user_client: TestClient,
    db_session: Session,
    user: User,
    proposed: tuple[int, int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, made = proposed

    def refused(*_: object, **__: object) -> None:
        raise Refusal("invalid", "invalid_spec", "No")

    monkeypatch.setattr(filters_service, "add_filter", refused)

    assert user_client.post(f"/api/v1/suggestions/{made}/accept", json={}).status_code == 400
    assert db_session.scalars(select(RuleSet).where(RuleSet.user_id == user.id)).all() == []


def test_extending_a_filter_that_now_does_something_else_is_refused(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, _ = proposed
    body = {"name": "Inbox", "folder": ["INBOX"], "trigger": "automatic"}
    rule_set = user_client.post(f"/api/v1/accounts/{account}/rule-sets", json=body).json()["id"]
    action = {"type": "move_to", "args": {"folder": ["Shops"]}}
    then = {"criterion": {"type": "from_is_any", "args": {"addrs": ["a@shop.example"]}}}
    added = user_client.post(
        f"/api/v1/rule-sets/{rule_set}/filters",
        json={"name": "Shops", "spec": then | {"action": action}},
    ).json()["id"]
    extend = FilterSuggestion(
        user_id=user.id,
        account_id=account,
        folder="INBOX",
        kind="extend",
        filter_id=added,
        keys=[{"kind": "from", "value": "b@shop.example"}],
        action="move",
        destination="Shops",
        spec=then | {"action": action},
        fingerprint="extend",
        agree=3,
        disagree=0,
        evidence=[],
    )
    db_session.add(extend)
    db_session.commit()
    user_client.patch(
        f"/api/v1/filters/{added}", json={"spec": then | {"action": {"type": "trash"}}}
    )

    response = user_client.post(f"/api/v1/suggestions/{extend.id}/accept", json={})

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "filter_changed"


def test_accepting_a_disable_suggestion_turns_its_filter_off(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    added = user_client.post(f"/api/v1/suggestions/{made}/accept", json={}).json()["filter_id"]
    unused = FilterSuggestion(
        user_id=user.id,
        account_id=account,
        folder="INBOX",
        kind="disable",
        filter_id=added,
        keys=[],
        action="disable",
        fingerprint=f"disable:{added}",
        agree=0,
        disagree=0,
        evidence=[],
    )
    db_session.add(unused)
    db_session.commit()

    response = user_client.post(f"/api/v1/suggestions/{unused.id}/accept", json={})

    assert response.status_code == 200, response.json()
    assert response.json()["filter_id"] == added
    db_session.expire_all()
    turned_off = db_session.get(Filter, added)
    assert turned_off is not None
    assert turned_off.enabled is False


def test_a_review_suggestion_cannot_be_accepted(
    user_client: TestClient, db_session: Session, user: User, proposed: tuple[int, int]
) -> None:
    account, made = proposed
    added = user_client.post(f"/api/v1/suggestions/{made}/accept", json={}).json()["filter_id"]
    review = FilterSuggestion(
        user_id=user.id,
        account_id=account,
        folder="INBOX",
        kind="review",
        filter_id=added,
        keys=[],
        action="review",
        fingerprint=f"review:{added}",
        agree=3,
        disagree=0,
        evidence=[],
    )
    db_session.add(review)
    db_session.commit()

    response = user_client.post(f"/api/v1/suggestions/{review.id}/accept", json={})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "not_acceptable"
