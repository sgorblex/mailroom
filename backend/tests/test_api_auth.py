from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import delete, func, select, update

from mailroom.api.deps import CurrentUser  # noqa: TC001  (FastAPI reads it at runtime)
from mailroom.auth.sessions import (
    SESSION_COOKIE_NAME,
    create_session,
    seen_session,
    set_session_time_zone,
)
from mailroom.auth.users import set_time_zone, time_zone_of
from mailroom.config.features import Features
from mailroom.models import User, UserSession
from mailroom_core.config import time_zone_name
from tests.conftest import PASSWORD, USERNAME

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient


EVERY_FEATURE = ["mail", "mcp", "filters"]
APPEARANCE = {
    "theme": "system",
    "accent": "default",
    "density": "comfortable",
    "text_size": "default",
    "reading_pane": "right",
    "home": "all_inboxes",
    "swipe_left": "trash",
    "swipe_right": "archive",
    "row_actions": ["star", "handled"],
    "touch_row_actions": ["handled"],
    "quick_actions": [
        "unsubscribe",
        "archive",
        "trash",
        "star",
        "read",
        "move",
        "report_spam",
        "handled",
        "snooze",
        "mute",
        "tag",
    ],
    "single_key_shortcuts": True,
}
SIGNED_IN = {
    "user": {
        "username": USERNAME,
        "is_admin": False,
        "time_zone": None,
        "mark_read_subfolders": True,
        "index_max_age_days": None,
        "conversations": True,
        "inbox_subfolders": False,
        "image_proxy": True,
        "images_on_arrival": "trusted",
        "shown_views": ["all_inboxes"],
        "undo_send_seconds": 10,
        "notification_actions": ["archive", "read"],
        "appearance": APPEARANCE,
        "learn_from_triage": True,
        "learn_from_agents": False,
        "has_password": True,
    },
    "features": EVERY_FEATURE,
}
SIGNED_OUT = {"user": None, "features": EVERY_FEATURE}
DEVICE_ZONE = "/api/v1/auth/me/device-time-zone"
CREDENTIALS = {"username": USERNAME, "password": PASSWORD}


def test_protected_route_needs_a_session(db_session: Session, user: User) -> None:
    from fastapi import FastAPI
    from starlette.testclient import TestClient

    from mailroom.api.deps import get_db_session
    from mailroom.auth.sessions import create_session

    application = FastAPI()

    @application.get("/protected")
    def protected(current: CurrentUser) -> dict[str, str]:
        return {"username": current.username}

    application.dependency_overrides[get_db_session] = lambda: db_session
    with TestClient(application) as client:
        response = client.get("/protected")
        assert response.status_code == 401
        assert response.json() == {"detail": "Not authenticated"}
        client.cookies.set(SESSION_COOKIE_NAME, "not-a-session")
        assert client.get("/protected").status_code == 401
        client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
        assert client.get("/protected").json() == {"username": USERNAME}


def test_unknown_session_is_signed_out(api_client: TestClient) -> None:
    assert api_client.get("/api/v1/auth/me").json() == SIGNED_OUT
    api_client.cookies.set(SESSION_COOKIE_NAME, "not-a-session")
    assert api_client.get("/api/v1/auth/me").json() == SIGNED_OUT


def test_me_names_the_instances_features(
    user_client: TestClient, application: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        application.state, "features", Features(mail=False, mcp=True, filters=False)
    )
    assert user_client.get("/api/v1/auth/me").json()["features"] == ["mcp"]
    monkeypatch.setattr(
        application.state, "features", Features(mail=False, mcp=False, filters=False)
    )
    assert user_client.get("/api/v1/auth/me").json()["features"] == []
    user_client.cookies.clear()
    assert user_client.get("/api/v1/auth/me").json() == {"user": None, "features": []}


@pytest.mark.parametrize("path", ["/api/v1/health", "/api/v1/ready", "/api/v1/version", "/healthz"])
def test_health_readiness_and_version_stay_public(api_client: TestClient, path: str) -> None:
    assert api_client.get(path).status_code == 200


@pytest.mark.usefixtures("user")
def test_sign_in_and_out(api_client: TestClient) -> None:
    response = api_client.post("/api/v1/auth/login", json=CREDENTIALS)
    assert response.status_code == 200
    assert response.json() == SIGNED_IN["user"]
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f"{SESSION_COOKIE_NAME}=")
    for flag in ("HttpOnly", "Secure", "SameSite=strict", "Path=/", "Max-Age=1209600"):
        assert flag in cookie

    assert api_client.get("/api/v1/auth/me").json() == SIGNED_IN

    token = api_client.cookies[SESSION_COOKIE_NAME]
    assert api_client.post("/api/v1/auth/logout").status_code == 204
    assert api_client.get("/api/v1/auth/me").json() == SIGNED_OUT

    api_client.cookies.set(SESSION_COOKIE_NAME, token)
    assert api_client.get("/api/v1/auth/me").json() == SIGNED_OUT


@pytest.mark.usefixtures("user")
def test_usernames_ignore_case(api_client: TestClient) -> None:
    response = api_client.post(
        "/api/v1/auth/login", json={**CREDENTIALS, "username": f" {USERNAME.upper()} "}
    )
    assert response.status_code == 200


@pytest.mark.usefixtures("user")
@pytest.mark.parametrize(
    "credentials",
    [{**CREDENTIALS, "password": PASSWORD + "!"}, {**CREDENTIALS, "username": "bob"}],
    ids=["wrong password", "unknown user"],
)
def test_wrong_credentials_are_refused_alike(
    api_client: TestClient, credentials: dict[str, str]
) -> None:
    response = api_client.post("/api/v1/auth/login", json=credentials)
    assert response.status_code == 401
    assert response.json() == {"detail": "Wrong username or password"}
    assert "set-cookie" not in response.headers


def test_expired_session_is_refused(user_client: TestClient, db_session: Session) -> None:
    assert user_client.get("/api/v1/auth/me").json() == SIGNED_IN
    db_session.execute(
        update(UserSession).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
    )
    assert user_client.get("/api/v1/auth/me").json() == SIGNED_OUT
    response = user_client.post("/api/v1/auth/logout")
    assert response.status_code == 204
    assert f"{SESSION_COOKIE_NAME}=" in response.headers["set-cookie"]


def test_deleting_a_user_ends_their_sessions(user_client: TestClient, db_session: Session) -> None:
    db_session.execute(delete(User))
    assert user_client.get("/api/v1/auth/me").json() == SIGNED_OUT
    assert db_session.query(UserSession).count() == 0


@pytest.mark.usefixtures("user")
def test_failed_attempts_make_the_client_wait(api_client: TestClient) -> None:
    wrong = {**CREDENTIALS, "password": "wrong"}
    assert api_client.post("/api/v1/auth/login", json=wrong).status_code == 401

    response = api_client.post("/api/v1/auth/login", json=CREDENTIALS)
    assert response.status_code == 429
    assert response.headers["retry-after"] == "1"


@pytest.mark.usefixtures("user")
@pytest.mark.parametrize(
    "headers",
    [
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
        {"Origin": "https://elsewhere.example"},
    ],
)
def test_cross_site_writes_are_refused(api_client: TestClient, headers: dict[str, str]) -> None:
    response = api_client.post("/api/v1/auth/login", json=CREDENTIALS, headers=headers)
    assert response.status_code == 403
    assert response.json() == {"detail": "Cross-site request refused"}


@pytest.mark.usefixtures("user")
@pytest.mark.parametrize(
    "headers", [{"Sec-Fetch-Site": "same-origin"}, {"Origin": "https://testserver"}]
)
def test_same_origin_writes_pass(api_client: TestClient, headers: dict[str, str]) -> None:
    response = api_client.post("/api/v1/auth/login", json=CREDENTIALS, headers=headers)
    assert response.status_code == 200


def test_the_user_sets_their_time_zone(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    response = user_client.put("/api/v1/auth/me/time-zone", json={"time_zone": "europe/rome"})
    assert response.status_code == 200
    assert response.json()["time_zone"] == "Europe/Rome"
    assert user_client.get("/api/v1/auth/me").json()["user"]["time_zone"] == "Europe/Rome"
    db_session.expire_all()
    assert time_zone_of(db_session, user.id) == "Europe/Rome"

    response = user_client.put("/api/v1/auth/me/time-zone", json={"time_zone": None})
    assert response.json()["time_zone"] is None
    db_session.expire_all()
    assert time_zone_of(db_session, user.id) == "UTC"


@pytest.mark.parametrize("zone", ["Mars/Olympus_Mons", "", 3, "Europe/Rome\n"])
def test_an_unknown_time_zone_is_refused(user_client: TestClient, zone: object) -> None:
    response = user_client.put("/api/v1/auth/me/time-zone", json={"time_zone": zone})
    assert response.status_code == 422
    assert user_client.get("/api/v1/auth/me").json()["user"]["time_zone"] is None


def test_a_browser_says_which_zone_it_is_in_for_its_own_session(
    api_client: TestClient, db_session: Session, user: User
) -> None:
    set_time_zone(db_session, user, time_zone_name("Europe/Rome"))
    phone, laptop = create_session(db_session, user), create_session(db_session, user)
    api_client.cookies.set(SESSION_COOKIE_NAME, phone)

    def say(zone: str) -> object:
        response = api_client.put(DEVICE_ZONE, json={"time_zone": zone})
        assert response.status_code == 200
        return response.json()

    assert say("asia/bangkok") == {"changed": True}
    assert say("Asia/Bangkok") == {"changed": False}
    db_session.expire_all()
    kept = [seen_session(db_session, token) for token in (phone, laptop)]
    assert [found and found[1].time_zone for found in kept] == ["Asia/Bangkok", None]
    assert time_zone_of(db_session, user.id) == "Europe/Rome"


def test_a_zone_told_for_a_session_ended_meanwhile_changes_nothing(
    db_session: Session, user: User
) -> None:
    found = seen_session(db_session, create_session(db_session, user))
    assert found is not None
    _, session = found
    db_session.execute(
        delete(UserSession).execution_options(synchronize_session=False)  # another request's
    )
    set_session_time_zone(db_session, session, time_zone_name("Asia/Bangkok"))
    assert db_session.scalar(select(func.count()).select_from(UserSession)) == 0


@pytest.mark.parametrize("zone", ["Mars/Olympus_Mons", None])
def test_a_device_zone_is_a_known_one(user_client: TestClient, zone: object) -> None:
    assert user_client.put(DEVICE_ZONE, json={"time_zone": zone}).status_code == 422


def test_saying_a_device_zone_needs_a_session(api_client: TestClient) -> None:
    assert api_client.put(DEVICE_ZONE, json={"time_zone": "UTC"}).status_code == 401


def test_setting_a_time_zone_needs_a_session(api_client: TestClient) -> None:
    response = api_client.put("/api/v1/auth/me/time-zone", json={"time_zone": "UTC"})
    assert response.status_code == 401


def test_the_user_picks_what_mark_all_as_read_does_first(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/mark-read-subfolders"
    response = user_client.put(route, json={"mark_read_subfolders": False})
    assert response.status_code == 200
    assert response.json()["mark_read_subfolders"] is False
    assert user_client.get("/api/v1/auth/me").json()["user"]["mark_read_subfolders"] is False
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.mark_read_subfolders is False

    for body in ({"mark_read_subfolders": "false"}, {"mark_read_subfolders": None}, {}):
        assert user_client.put(route, json=body).status_code == 422
    assert user_client.get("/api/v1/auth/me").json()["user"]["mark_read_subfolders"] is False

    cross_site = user_client.put(
        route, json={"mark_read_subfolders": True}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert cross_site.status_code == 403
    assert user_client.put(route, json={"mark_read_subfolders": True}).status_code == 200
    assert user_client.get("/api/v1/auth/me").json()["user"]["mark_read_subfolders"] is True


def test_picking_what_mark_all_as_read_does_needs_a_session(api_client: TestClient) -> None:
    response = api_client.put(
        "/api/v1/auth/me/mark-read-subfolders", json={"mark_read_subfolders": False}
    )
    assert response.status_code == 401


def test_the_user_picks_whether_lists_are_grouped_by_conversation(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/conversations"
    response = user_client.put(route, json={"conversations": False})
    assert (response.status_code, response.json()["conversations"]) == (200, False)
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.conversations is False
    for body in ({"conversations": "false"}, {"conversations": None}, {}):
        assert user_client.put(route, json=body).status_code == 422
    assert user_client.put(route, json={"conversations": True}).json()["conversations"] is True
    api_client.cookies.clear()
    assert api_client.put(route, json={"conversations": False}).status_code == 401


def test_the_user_turns_the_image_proxy_off_and_on(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/image-proxy"
    response = user_client.put(route, json={"image_proxy": False})
    assert (response.status_code, response.json()["image_proxy"]) == (200, False)
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.image_proxy is False
    for body in ({"image_proxy": "false"}, {"image_proxy": None}, {}):
        assert user_client.put(route, json=body).status_code == 422
    assert user_client.put(route, json={"image_proxy": True}).json()["image_proxy"] is True
    api_client.cookies.clear()
    assert api_client.put(route, json={"image_proxy": False}).status_code == 401


def test_the_user_picks_whether_all_inboxes_takes_in_subfolders(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/inbox-subfolders"
    response = user_client.put(route, json={"inbox_subfolders": True})
    assert (response.status_code, response.json()["inbox_subfolders"]) == (200, True)
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.inbox_subfolders is True
    for body in ({"inbox_subfolders": "true"}, {"inbox_subfolders": None}, {}):
        assert user_client.put(route, json=body).status_code == 422
    assert (
        user_client.put(route, json={"inbox_subfolders": False}).json()["inbox_subfolders"] is False
    )
    api_client.cookies.clear()
    assert api_client.put(route, json={"inbox_subfolders": True}).status_code == 401


def test_the_user_picks_which_built_in_views_the_sidebar_shows(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/shown-views"
    chosen = ["all_trash", "all_sent", "all_trash"]
    response = user_client.put(route, json={"shown_views": chosen})
    # Each once, in the sidebar's order; All inboxes hidden too, as asked.
    assert (response.status_code, response.json()["shown_views"]) == (
        200,
        ["all_sent", "all_trash"],
    )
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.shown_views == ["all_sent", "all_trash"]
    for body in ({"shown_views": ["all_mail"]}, {"shown_views": "all_sent"}, {}):
        assert user_client.put(route, json=body).status_code == 422
    assert user_client.put(route, json={"shown_views": []}).json()["shown_views"] == []
    api_client.cookies.clear()
    assert api_client.put(route, json={"shown_views": []}).status_code == 401


def test_the_user_picks_a_notification_s_buttons(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/notification-actions"
    response = user_client.put(route, json={"notification_actions": ["star", "star"]})
    assert (response.status_code, response.json()["notification_actions"]) == (200, ["star"])
    response = user_client.put(route, json={"notification_actions": ["handled", "star"]})
    assert (response.status_code, response.json()["notification_actions"]) == (
        200,
        ["handled", "star"],
    )
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.notification_actions == ["handled", "star"]
    for body in (
        {"notification_actions": ["archive", "read", "trash"]},
        {"notification_actions": ["delete"]},
        {"notification_actions": None},
        {},
    ):
        assert user_client.put(route, json=body).status_code == 422, body
    assert (
        user_client.put(route, json={"notification_actions": []}).json()["notification_actions"]
        == []
    )


def test_the_user_picks_how_long_send_waits_for_an_undo(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/undo-send"
    assert user_client.get("/api/v1/auth/me").json()["user"]["undo_send_seconds"] == 10
    response = user_client.put(route, json={"undo_send_seconds": 30})
    assert (response.status_code, response.json()["undo_send_seconds"]) == (200, 30)
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.undo_send_seconds == 30
    for body in (
        {"undo_send_seconds": -1},
        {"undo_send_seconds": 31},
        {"undo_send_seconds": "5"},
        {"undo_send_seconds": 5.5},
        {"undo_send_seconds": None},
        {},
    ):
        assert user_client.put(route, json=body).status_code == 422, body
    assert user_client.put(route, json={"undo_send_seconds": 0}).json()["undo_send_seconds"] == 0
    api_client.cookies.clear()
    assert api_client.put(route, json={"undo_send_seconds": 5}).status_code == 401


def test_the_user_picks_how_the_web_looks(
    user_client: TestClient, api_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/appearance"
    response = user_client.put(route, json={"theme": "dark", "accent": "violet"})
    assert response.status_code == 200
    assert response.json()["appearance"] == {**APPEARANCE, "theme": "dark", "accent": "violet"}
    response = user_client.put(route, json={"density": "compact", "theme": None})
    assert response.json()["appearance"] == {
        **APPEARANCE,
        "theme": "dark",
        "accent": "violet",
        "density": "compact",
    }
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    # Only the choices made: a later default reaches whoever never chose.
    assert stored.appearance == {"theme": "dark", "accent": "violet", "density": "compact"}
    response = user_client.put(route, json={"single_key_shortcuts": False})
    assert response.json()["appearance"]["single_key_shortcuts"] is False
    for body in (
        {},
        {"theme": None},
        {"theme": "sepia"},
        {"font": "serif"},
        {"swipe_left": "delete"},
        {"text_size": 2},
        {"row_actions": "star"},
        {"row_actions": ["delete"]},
        {"row_actions": ["star", "star"]},
        {"row_actions": ["star", "handled", "read", "trash"]},
        {"touch_row_actions": ["star", "star"]},
        {"touch_row_actions": ["star", "handled", "read"]},
        {"quick_actions": ["trash", "trash"]},
        {"quick_actions": ["reply"]},
        {"selection_actions": ["trash"]},
        {"single_key_shortcuts": "off"},
    ):
        assert user_client.put(route, json=body).status_code == 422, body
    api_client.cookies.clear()
    assert api_client.put(route, json={"theme": "light"}).status_code == 401


def test_a_quick_action_since_retired_leaves_the_rest_of_the_order(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    """*Move to another account*, which *Move to* took in: in an order stored before, and in one
    a page opened before still sends."""
    order = ["tag", "move_to_account", "move", "trash"]
    user.appearance = {"quick_actions": order}
    db_session.commit()
    shown = user_client.get("/api/v1/auth/me").json()["user"]["appearance"]
    assert shown["quick_actions"] == ["tag", "move", "trash"]
    response = user_client.put(
        "/api/v1/auth/me/appearance", json={"quick_actions": ["trash", "move_to_account", "tag"]}
    )
    assert response.json()["appearance"]["quick_actions"] == ["trash", "tag"]
    db_session.refresh(user)
    assert user.appearance == {"quick_actions": ["trash", "tag"]}


def test_a_swipe_can_open_the_move_or_snooze_picker(user_client: TestClient) -> None:
    response = user_client.put(
        "/api/v1/auth/me/appearance", json={"swipe_left": "move", "swipe_right": "snooze"}
    )
    assert response.status_code == 200
    assert response.json()["appearance"] == {
        **APPEARANCE,
        "swipe_left": "move",
        "swipe_right": "snooze",
    }


def test_the_user_picks_the_actions_a_row_shows(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/appearance"
    for chosen in (["trash", "read", "snooze"], []):
        response = user_client.put(route, json={"row_actions": chosen, "swipe_left": "menu"})
        assert response.json()["appearance"] == {
            **APPEARANCE,
            "row_actions": chosen,
            "swipe_left": "menu",
        }
        user_client.put(route, json={"row_actions": None, "density": "compact"})
        user_client.put(route, json={"density": "comfortable"})
        db_session.expire_all()
        stored = db_session.get(User, user.id)
        assert stored is not None
        assert stored.appearance["row_actions"] == chosen
    db_session.execute(
        update(User).where(User.id == user.id).values(appearance={"row_actions": ["star", "gone"]})
    )
    db_session.commit()
    assert user_client.get("/api/v1/auth/me").json()["user"]["appearance"] == APPEARANCE


def test_a_choice_no_longer_offered_reads_as_its_default(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    db_session.execute(
        update(User)
        .where(User.id == user.id)
        .values(appearance={"theme": "sepia", "accent": "rose", "retired": True})
    )
    db_session.commit()
    me = user_client.get("/api/v1/auth/me").json()["user"]
    assert me["appearance"] == {**APPEARANCE, "accent": "rose"}
    user_client.put("/api/v1/auth/me/appearance", json={"home": "mail"})
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.appearance == {"accent": "rose", "home": "mail"}


def test_the_user_limits_the_index_to_recent_mail(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/index-max-age"
    response = user_client.put(route, json={"index_max_age_days": 365})
    assert response.status_code == 200
    assert response.json()["index_max_age_days"] == 365
    assert user_client.get("/api/v1/auth/me").json()["user"]["index_max_age_days"] == 365
    db_session.expire_all()
    stored = db_session.get(User, user.id)
    assert stored is not None
    assert stored.index_max_age_days == 365

    for body in (
        {"index_max_age_days": 0},
        {"index_max_age_days": 36501},
        {"index_max_age_days": "30"},
        {"index_max_age_days": 30.5},
        {"index_max_age_days": 30, "other": 1},
        {},
    ):
        assert user_client.put(route, json=body).status_code == 422, body
    assert user_client.get("/api/v1/auth/me").json()["user"]["index_max_age_days"] == 365

    cross_site = user_client.put(
        route, json={"index_max_age_days": None}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert cross_site.status_code == 403
    assert user_client.put(route, json={"index_max_age_days": None}).status_code == 200
    assert user_client.get("/api/v1/auth/me").json()["user"]["index_max_age_days"] is None


def test_limiting_the_index_needs_a_session(api_client: TestClient) -> None:
    response = api_client.put("/api/v1/auth/me/index-max-age", json={"index_max_age_days": 30})
    assert response.status_code == 401


def test_a_cross_site_time_zone_change_is_refused(user_client: TestClient) -> None:
    response = user_client.put(
        "/api/v1/auth/me/time-zone",
        json={"time_zone": "UTC"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert response.status_code == 403
