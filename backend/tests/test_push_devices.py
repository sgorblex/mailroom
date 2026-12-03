"""Web Push devices and the instance's VAPID key: sealing, made once, the ``/me/push`` routes with
their refusals, and devices going with their session and their user."""

from __future__ import annotations

import base64
import ipaddress
import logging
import threading
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.testclient import TestClient

from mailroom.auth.api_tokens import create_token
from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session, end_session
from mailroom.auth.sign_in_client import SignInClient
from mailroom.auth.users import create_user, remove_user
from mailroom.errors import Refusal
from mailroom.mcp.groups import GROUPS
from mailroom.models import PushKey, PushSubscription, UserSession
from mailroom.push import devices, endpoints, keys
from mailroom.push.devices import MAX_DEVICES
from mailroom.push.keys import vapid_key
from mailroom.push.sealed_key import (
    SealedKeyError,
    open_private_key,
    push_subkey,
    seal_private_key,
)
from mailroom.reach import WHOLE
from mailroom_core.crypto import secrets_subkey
from tests.conftest import PASSWORD
from tests.test_api_compose import detail

if TYPE_CHECKING:
    from collections.abc import Iterator

    from fastapi import FastAPI
    from sqlalchemy.engine import Engine

    from mailroom.models import User

pytestmark = pytest.mark.integration

PATH = "/api/v1/me/push"
DEVICES = f"{PATH}/devices"
FCM = "https://fcm.googleapis.com/fcm/send/dGhpcyBpcyBhIHNlY3JldA:APA91bHsecret"
MOZILLA = "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABsecret"
APPLE = "https://web.push.apple.com/QGuQyavXutnMH4fRFWsbmMlCBz7-secret"
EDGE = "https://wns2-par02p.notify.windows.com/w/?token=BQYAAABsecret"
CHROME_JMT = "https://jmt17.google.com/fcm/send/dGhpcyBpcyBhIHNlY3JldA:APA91bHsecret"
CHROME_GCM = "https://android.googleapis.com/gcm/send/dGhpcyBpcyBhIHNlY3JldA:APA91bHsecret"
FIREFOX = SignInClient(device="Firefox · Linux", ip=None)
PUBLIC = [ipaddress.ip_address("142.250.180.10")]


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def browser_point() -> bytes:
    private = ec.generate_private_key(ec.SECP256R1())
    return private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def subscription(endpoint: str = FCM, **fields: Any) -> dict[str, Any]:
    keys = {"p256dh": b64(browser_point()), "auth": b64(bytes(range(16)))}
    return {"endpoint": endpoint, "keys": keys, "expirationTime": None, **fields}


@pytest.fixture(autouse=True)
def _public_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every host resolves to a public address, without asking a resolver."""
    monkeypatch.setattr(endpoints, "resolve", lambda _host: PUBLIC)
    monkeypatch.delenv(endpoints.PUSH_SERVICE_HOSTS_ENV, raising=False)


def signed_in(
    application: FastAPI, db: Session, user: User, client: SignInClient = FIREFOX
) -> TestClient:
    browser = TestClient(application, base_url="https://testserver")
    browser.cookies.set(SESSION_COOKIE_NAME, create_session(db, user, client))
    return browser


@pytest.fixture
def browser(
    api_client: TestClient, application: FastAPI, db_session: Session, user: User
) -> TestClient:
    _ = api_client  # the routes' database is the test's
    return signed_in(application, db_session, user)


def added(client: TestClient, endpoint: str = FCM, **fields: Any) -> dict[str, Any]:
    response = client.post(DEVICES, json=subscription(endpoint, **fields))
    assert response.status_code == 201, response.text
    device: dict[str, Any] = response.json()
    return device


def rows(db: Session) -> list[PushSubscription]:
    query = select(PushSubscription).order_by(PushSubscription.id)
    return list(db.scalars(query.execution_options(populate_existing=True)))


# Sealing


def test_the_private_key_opens_only_beside_its_public_key_under_its_own_subkey() -> None:
    secrets = bytes(range(32))
    subkey = push_subkey(secrets)
    public, private = keys.new_key_pair()
    blob = seal_private_key(subkey, public, private)
    assert private not in blob
    assert open_private_key(subkey, public, blob) == private
    with pytest.raises(SealedKeyError):
        open_private_key(subkey, browser_point(), blob)
    with pytest.raises(SealedKeyError):
        open_private_key(push_subkey(bytes(32)), public, blob)
    # The mailbox passwords' subkey, from the same secrets key, is another key.
    assert bytes(secrets_subkey(secrets)) != bytes(subkey)
    with pytest.raises(SealedKeyError):
        open_private_key(push_subkey(secrets), public, blob[:-1] + bytes([blob[-1] ^ 1]))
    with pytest.raises(SealedKeyError):
        open_private_key(subkey, public, b"\x02" + blob[1:])


# The key


def test_without_the_secrets_key_there_is_no_push_key(db_session: Session) -> None:
    with pytest.raises(Refusal) as refused:
        vapid_key(db_session, None)
    assert (refused.value.kind, refused.value.code) == ("unavailable", "secrets_key_missing")
    assert db_session.scalar(select(PushKey)) is None


def test_the_key_is_made_once_and_its_halves_belong_together(db_session: Session) -> None:
    subkey = push_subkey(bytes(range(32)))
    first, second = vapid_key(db_session, subkey), vapid_key(db_session, subkey)
    assert first.public_key == second.public_key
    assert len(first.public_key) == 65
    derived = first.private_key.public_key().public_bytes(
        Encoding.X962, PublicFormat.UncompressedPoint
    )
    assert derived == first.public_key
    with pytest.raises(IntegrityError), db_session.begin_nested():
        db_session.execute(
            text(
                "INSERT INTO app.push_key (id, public_key, private_key_sealed) VALUES (2, :p, '')"
            ),
            {"p": first.public_key},
        )


@pytest.fixture
def no_stored_key(migrated_engine: Engine) -> Iterator[None]:
    """The worker database holds no committed key before and after the test."""
    with Session(migrated_engine) as db:
        db.execute(delete(PushKey))
        db.commit()
    yield
    with Session(migrated_engine) as db:
        db.execute(delete(PushKey))
        db.commit()


@pytest.mark.usefixtures("no_stored_key")
def test_two_processes_making_the_key_at_once_make_one(
    migrated_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    subkey = push_subkey(bytes(range(32)))
    both_made = threading.Barrier(2, timeout=10)
    made = keys.new_key_pair

    def new_key_pair() -> tuple[bytes, bytes]:
        pair = made()
        both_made.wait()  # neither inserts before both found none
        return pair

    monkeypatch.setattr(keys, "new_key_pair", new_key_pair)
    found: list[bytes] = []

    def ask() -> None:
        with Session(migrated_engine) as db:
            found.append(vapid_key(db, subkey).public_key)

    threads = [threading.Thread(target=ask) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    with Session(migrated_engine) as db:
        stored = db.scalars(select(PushKey)).all()
    assert len(found) == 2
    assert len(stored) == 1
    assert found == [stored[0].public_key] * 2


# The status


def test_the_status_gives_the_key_a_browser_subscribes_with(browser: TestClient) -> None:
    first = browser.get(PATH).json()
    assert first["available"] is True
    assert first["reason"] is None
    raw = base64.urlsafe_b64decode(first["public_key"] + "==")
    assert len(raw) == 65
    assert raw[0] == 4
    assert browser.get(PATH).json() == first


def test_without_the_secrets_key_push_is_off_and_says_so(
    browser: TestClient, application: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "push_subkey", None)
    assert browser.get(PATH).json() == {
        "available": False,
        "reason": "secrets_key_missing",
        "public_key": None,
    }
    assert detail(browser.post(DEVICES, json=subscription())) == (503, "secrets_key_missing")


def test_a_key_sealed_under_another_secrets_key_is_replaced_with_the_devices(
    browser: TestClient,
    db_session: Session,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(application.state, "push_subkey", push_subkey(bytes(32)))
    old = vapid_key(db_session, push_subkey(bytes(32))).public_key
    added(browser)
    monkeypatch.setattr(application.state, "push_subkey", push_subkey(bytes(range(32))))
    with caplog.at_level(logging.WARNING, logger="mailroom.push.keys"):
        status = browser.get(PATH).json()
    assert status["available"] is True
    assert base64.urlsafe_b64decode(status["public_key"] + "==") != old
    assert rows(db_session) == []
    [record] = [r for r in caplog.records if r.getMessage() == "push_key_replaced"]
    assert record.levelno == logging.WARNING
    assert record.subscriptions_removed == 1
    # Opened now: nothing more is replaced.
    assert browser.get(PATH).json() == status
    added(browser)
    assert browser.get(PATH).json() == status
    assert len(rows(db_session)) == 1


@pytest.mark.usefixtures("no_stored_key")
def test_two_processes_finding_the_key_unusable_replace_it_once(
    migrated_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    with Session(migrated_engine) as db:
        vapid_key(db, push_subkey(bytes(32)))
    subkey = push_subkey(bytes(range(32)))
    both_found = threading.Barrier(2, timeout=10)
    replace, made = keys.replace_unusable_key, keys.new_key_pair
    pairs: list[bytes] = []

    def replace_unusable_key(db: Session, subkey: keys.PushSubkey) -> keys.VapidKey:
        both_found.wait()  # both found the key unusable before either replaces it
        return replace(db, subkey)

    def new_key_pair() -> tuple[bytes, bytes]:
        pair = made()
        pairs.append(pair[0])
        return pair

    monkeypatch.setattr(keys, "replace_unusable_key", replace_unusable_key)
    monkeypatch.setattr(keys, "new_key_pair", new_key_pair)
    found: list[bytes] = []

    def ask() -> None:
        with Session(migrated_engine) as db:
            found.append(vapid_key(db, subkey).public_key)

    threads = [threading.Thread(target=ask) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(pairs) == 1
    assert found == pairs * 2


# Who may call


ROUTES = [
    ("GET", PATH),
    ("GET", DEVICES),
    ("POST", DEVICES),
    ("PATCH", f"{DEVICES}/1"),
    ("DELETE", f"{DEVICES}/1"),
    ("POST", f"{DEVICES}/1/test"),
    ("POST", f"{DEVICES}/current/test"),
]


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_signed_out_browsers_are_refused(api_client: TestClient, method: str, path: str) -> None:
    assert api_client.request(method, path, json={} if method != "GET" else None).status_code == 401


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_no_api_token_reaches_them(
    api_client: TestClient,
    application: FastAPI,
    db_session: Session,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
) -> None:
    _ = api_client
    monkeypatch.setattr(application.state, "tool_groups", GROUPS)
    _token, raw = create_token(
        db_session,
        user.id,
        name="Script",
        tool_groups=[group.name for group in GROUPS],
        reach=WHOLE,
        expires_in=None,
    )
    script = TestClient(
        application, base_url="https://testserver", headers={"Authorization": f"Bearer {raw}"}
    )
    body = subscription() if method == "POST" else ({} if method != "GET" else None)
    assert detail(script.request(method, path, json=body)) == (403, "token_not_accepted")
    assert rows(db_session) == []


# Subscribing


def test_a_browser_subscribes_and_lists_its_device_first(
    browser: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    device = added(browser)
    assert device["label"] == "Firefox · Linux"
    assert (device["current"], device["signed_in"], device["service"]) == (True, True, "google")
    assert device["hide_content"] is False
    assert (device["last_ok_at"], device["last_error"], device["last_error_at"]) == (None,) * 3
    assert "endpoint" not in device
    assert "keys" not in device
    phone = signed_in(application, db_session, user, SignInClient(device="Safari · iOS"))
    added(phone, APPLE, label="  Phone  ")
    listed = browser.get(DEVICES)
    assert listed.headers["cache-control"] == "private, no-store"
    assert [(d["label"], d["current"], d["service"]) for d in listed.json()] == [
        ("Firefox · Linux", True, "google"),
        ("Phone", False, "apple"),
    ]
    assert [d["current"] for d in phone.get(DEVICES).json()] == [True, False]
    stored = rows(db_session)
    assert stored[0].endpoint == FCM
    assert (len(stored[0].p256dh), len(stored[0].auth)) == (65, 16)


@pytest.mark.parametrize("endpoint", [FCM, CHROME_JMT, CHROME_GCM, MOZILLA, APPLE, EDGE])
def test_each_browser_vendors_push_service_is_taken(browser: TestClient, endpoint: str) -> None:
    added(browser, endpoint)


@pytest.mark.parametrize(
    ("endpoint", "code"),
    [
        ("http://fcm.googleapis.com/fcm/send/x", "push_endpoint_invalid"),
        ("https://fcm.googleapis.com:8443/fcm/send/x", "push_endpoint_invalid"),
        ("https://user:pw@fcm.googleapis.com/fcm/send/x", "push_endpoint_invalid"),
        ("https://fcm.googleapis.com/fcm/send/x#frag", "push_endpoint_invalid"),
        ("fcm.googleapis.com/fcm/send/x", "push_endpoint_invalid"),
        ("https://fcm.googleapis.com/fcm/send/ü", "push_endpoint_invalid"),
        ("https://142.250.180.10/fcm/send/x", "push_endpoint_invalid"),
        ("https://[2a00:1450::1]/fcm/send/x", "push_endpoint_invalid"),
        ("https://push.example.org/x", "push_service_unknown"),
        ("https://fcm.googleapis.com.example.org/x", "push_service_unknown"),
        ("https://evilpush.apple.com.example.org/x", "push_service_unknown"),
        ("https://notify.windows.com/x", "push_service_unknown"),
        ("https://xnotify.windows.com/x", "push_service_unknown"),
        (f"https://fcm.googleapis.com/{'x' * 2048}", None),
    ],
)
def test_an_endpoint_that_is_no_push_service_is_refused(
    browser: TestClient, db_session: Session, endpoint: str, code: str | None
) -> None:
    response = browser.post(DEVICES, json=subscription(endpoint))
    if code is None:
        assert response.status_code == 422
    else:
        assert detail(response) == (400, code)
        assert endpoint not in response.text
    assert rows(db_session) == []


def test_a_refused_service_logs_its_host_but_never_the_endpoint(
    browser: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    endpoint = "https://push.example.org/wpush/v2/secret-token"
    with caplog.at_level(logging.INFO, logger="mailroom.push.endpoints"):
        assert detail(browser.post(DEVICES, json=subscription(endpoint))) == (
            400,
            "push_service_unknown",
        )
    [record] = [r for r in caplog.records if r.getMessage() == "push_service_unknown"]
    assert record.__dict__["push_host"] == "push.example.org"
    assert "secret-token" not in caplog.text


def test_a_host_the_instance_adds_is_taken_but_only_at_public_addresses(
    browser: TestClient,
    application: FastAPI,
    db_session: Session,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(endpoints.PUSH_SERVICE_HOSTS_ENV, "push.example.org, *.push.example.net")
    assert added(browser, "https://push.example.org/a")["service"] == "other"
    added(signed_in(application, db_session, user), "https://eu.push.example.net/b")
    for private in ("10.0.0.7", "127.0.0.1", "::ffff:192.168.0.1", "fe80::1"):
        monkeypatch.setattr(endpoints, "resolve", lambda _h, a=private: [ipaddress.ip_address(a)])
        refused = browser.post(DEVICES, json=subscription("https://push.example.org/c"))
        assert detail(refused) == (400, "push_endpoint_private"), private

    def unresolved(_host: str) -> list[Any]:
        raise OSError

    monkeypatch.setattr(endpoints, "resolve", unresolved)
    refused = browser.post(DEVICES, json=subscription("https://push.example.org/d"))
    assert detail(refused) == (400, "push_endpoint_private")


def test_an_added_host_list_leaves_out_what_is_no_host(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    raw = "https://push.example.org *.com push.example.org:443 a..b *.ok.example.com 10.0.0.1"
    monkeypatch.setenv(endpoints.PUSH_SERVICE_HOSTS_ENV, raw)
    with caplog.at_level(logging.WARNING):
        assert endpoints.extra_push_service_hosts() == ("*.ok.example.com",)
    assert endpoints.is_push_service("a.ok.example.com")
    assert not endpoints.is_push_service("ok.example.com")


@pytest.mark.parametrize(
    "keys_given",
    [
        {"p256dh": b64(b"\x04" + bytes(64)), "auth": b64(bytes(16))},  # not on the curve
        {"p256dh": b64(browser_point()[:33]), "auth": b64(bytes(16))},
        {"p256dh": b64(b"\x02" + browser_point()[1:33]), "auth": b64(bytes(16))},
        {"p256dh": b64(browser_point()), "auth": b64(bytes(15))},
        {"p256dh": b64(browser_point()), "auth": b64(bytes(17))},
        {"p256dh": base64.b64encode(browser_point()).decode() + "+/", "auth": b64(bytes(16))},
        {"p256dh": b64(browser_point()), "auth": "not base64!"},
    ],
)
def test_keys_that_are_not_a_browsers_are_refused(
    browser: TestClient, db_session: Session, keys_given: dict[str, str]
) -> None:
    body = {**subscription(), "keys": keys_given}
    assert detail(browser.post(DEVICES, json=body)) == (400, "push_keys_invalid")
    assert rows(db_session) == []


def test_padded_keys_are_taken(browser: TestClient) -> None:
    body = subscription()
    body["keys"] = {
        "p256dh": base64.urlsafe_b64encode(browser_point()).decode(),
        "auth": base64.urlsafe_b64encode(bytes(16)).decode(),
    }
    assert browser.post(DEVICES, json=body).status_code == 201


def test_a_user_has_so_many_devices_and_a_large_body_is_refused(
    api_client: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    _ = api_client
    for n in range(MAX_DEVICES):
        added(signed_in(application, db_session, user), f"{FCM}{n}")
    browser = signed_in(application, db_session, user)
    assert detail(browser.post(DEVICES, json=subscription())) == (409, "too_many_push_devices")
    assert len(rows(db_session)) == MAX_DEVICES
    # The same browser again, or one replacing its own, is no new device.
    again = signed_in(application, db_session, user)
    added(again, f"{FCM}0")
    huge = {**subscription(), "label": "x" * 9000}
    assert detail(browser.post(DEVICES, json=huge)) == (413, "too_large")
    assert browser.post(DEVICES, json=subscription(label="x" * 65)).status_code == 422


# The same browser again


def test_subscribing_again_keeps_the_device_and_its_choices(
    browser: TestClient, db_session: Session
) -> None:
    first = added(browser, label="Laptop")
    browser.patch(f"{DEVICES}/{first['id']}", json={"hide_content": True})
    db_session.execute(update(PushSubscription).values(last_error="gone"))
    old_keys = rows(db_session)[0].p256dh
    again = added(browser)
    assert again["id"] == first["id"]
    assert (again["label"], again["hide_content"], again["last_error"]) == ("Laptop", True, None)
    assert rows(db_session)[0].p256dh != old_keys


def test_a_new_endpoint_replaces_the_sessions_device_keeping_its_choices(
    browser: TestClient, db_session: Session
) -> None:
    first = added(browser, label="Laptop")
    browser.patch(f"{DEVICES}/{first['id']}", json={"hide_content": True})
    second = added(browser, MOZILLA)
    assert second["id"] != first["id"]
    assert (second["label"], second["hide_content"], second["service"]) == (
        "Laptop",
        True,
        "mozilla",
    )
    assert [row.endpoint for row in rows(db_session)] == [MOZILLA]


def test_an_endpoint_moves_to_the_session_that_subscribes_it(
    browser: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    added(browser, label="Laptop")
    browser.patch(f"{DEVICES}/{rows(db_session)[0].id}", json={"hide_content": True})
    again = signed_in(application, db_session, user, SignInClient(device="Chrome · Linux"))
    moved = added(again)
    assert (moved["label"], moved["hide_content"], moved["current"]) == ("Laptop", True, True)
    assert browser.get(DEVICES).json()[0]["current"] is False
    bob = create_user(db_session, "bob", PASSWORD)
    taken = added(signed_in(application, db_session, bob, SignInClient(device="Chrome · Linux")))
    assert (taken["label"], taken["hide_content"]) == ("Chrome · Linux", False)
    assert browser.get(DEVICES).json() == []
    assert [row.user_id for row in rows(db_session)] == [bob.id]


def test_a_subscription_made_with_a_replaced_key_is_refused(
    browser: TestClient, application: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "push_subkey", push_subkey(bytes(32)))
    old = browser.get(PATH).json()["public_key"]
    monkeypatch.setattr(application.state, "push_subkey", push_subkey(bytes(range(32))))
    refused = browser.post(DEVICES, json=subscription(application_server_key=old))
    assert detail(refused) == (409, "push_key_changed")
    current = browser.get(PATH).json()["public_key"]
    assert current != old
    assert added(browser, application_server_key=current)["current"] is True
    bad = browser.post(DEVICES, json=subscription(application_server_key=b64(bytes(64))))
    assert detail(bad) == (400, "push_keys_invalid")


def test_subscribing_waits_for_a_key_being_replaced(
    browser: TestClient, db_session: Session
) -> None:
    current = browser.get(PATH).json()["public_key"]
    added(browser, application_server_key=current)
    locks = db_session.execute(
        text(
            "SELECT mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation "
            "WHERE c.relname = 'push_key' AND l.pid = pg_backend_pid()"
        )
    ).scalars()
    # Held until the test's transaction ends: FOR SHARE takes a row-share lock on the table.
    assert "RowShareLock" in set(locks)


def test_a_renewed_subscription_replaces_the_device_it_names(
    browser: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    first = added(browser, label="Laptop")
    browser.patch(f"{DEVICES}/{first['id']}", json={"hide_content": True})
    # The service worker's request, from a session the browser signed in with since.
    again = signed_in(application, db_session, user, SignInClient(device="Chrome · Linux"))
    renewed = added(again, MOZILLA, replaces=FCM)
    assert (renewed["label"], renewed["hide_content"], renewed["current"]) == ("Laptop", True, True)
    assert [row.endpoint for row in rows(db_session)] == [MOZILLA]
    # Gone already (its push service answered 410): the choices sent are taken.
    db_session.execute(delete(PushSubscription))
    taken = added(again, APPLE, replaces=MOZILLA, label="Phone", hide_content=True)
    assert (taken["label"], taken["hide_content"]) == ("Phone", True)
    bob = signed_in(application, db_session, create_user(db_session, "bob", PASSWORD))
    refused = bob.post(DEVICES, json=subscription(EDGE, replaces=APPLE))
    assert detail(refused) == (404, "push_device_not_found")
    assert [row.endpoint for row in rows(db_session)] == [APPLE]


def test_a_new_device_takes_the_choices_it_is_sent(browser: TestClient) -> None:
    device = added(browser, hide_content=True)
    assert (device["label"], device["hide_content"]) == ("Firefox · Linux", True)
    kept = added(browser)
    assert kept["hide_content"] is True
    assert added(browser, hide_content=False)["hide_content"] is False


def test_a_session_ending_while_it_subscribes_is_signed_out(
    browser: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    subscribe_now = devices._subscribe  # noqa: SLF001

    def ended_meanwhile(db: Session, session_id: int, *args: Any) -> PushSubscription:
        db.execute(delete(UserSession).where(UserSession.id == session_id))
        db.commit()
        return subscribe_now(db, session_id, *args)

    monkeypatch.setattr(devices, "_subscribe", ended_meanwhile)
    assert browser.post(DEVICES, json=subscription()).status_code == 401
    assert rows(db_session) == []


def test_an_endpoint_taken_twice_meanwhile_is_busy_and_never_logged(
    browser: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def taken(*_args: Any) -> PushSubscription:
        raise IntegrityError("INSERT", {}, Exception(f"Key (endpoint)=({FCM}) already exists"))

    monkeypatch.setattr(devices, "_subscribe", taken)
    monkeypatch.setattr(devices, "_constraint", lambda _error: "uq_push_subscription_endpoint")
    with caplog.at_level(logging.DEBUG):
        assert detail(browser.post(DEVICES, json=subscription())) == (409, "push_device_busy")
    assert FCM not in caplog.text
    assert rows(db_session) == []


# Changing and removing


def test_a_device_is_renamed_and_hides_its_content(browser: TestClient) -> None:
    device = added(browser)
    path = f"{DEVICES}/{device['id']}"
    changed = browser.patch(path, json={"label": " Work laptop ", "hide_content": True}).json()
    assert (changed["label"], changed["hide_content"]) == ("Work laptop", True)
    kept = browser.patch(path, json={"hide_content": False}).json()
    assert (kept["label"], kept["hide_content"]) == ("Work laptop", False)
    assert browser.patch(path, json={"label": None}).json()["label"] is None
    assert browser.patch(path, json={"label": ""}).status_code == 422


def test_only_its_user_changes_or_removes_a_device(
    browser: TestClient, application: FastAPI, db_session: Session
) -> None:
    device = added(browser)
    bob = signed_in(application, db_session, create_user(db_session, "bob", PASSWORD))
    path = f"{DEVICES}/{device['id']}"
    assert bob.patch(path, json={"hide_content": True}).status_code == 404
    assert bob.delete(path).status_code == 404
    assert bob.get(DEVICES).json() == []
    assert browser.delete(path).status_code == 204
    assert browser.delete(path).status_code == 404
    assert rows(db_session) == []


# Going with the session and the user


def test_a_device_goes_with_its_session(
    browser: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    added(browser)
    other = signed_in(application, db_session, user)
    added(other, MOZILLA)
    end_session(db_session, browser.cookies[SESSION_COOKIE_NAME])
    assert [row.endpoint for row in rows(db_session)] == [MOZILLA]
    other.post("/api/v1/auth/logout")
    assert rows(db_session) == []


def test_an_expired_sessions_device_is_listed_as_signed_out_until_it_is_swept(
    browser: TestClient, application: FastAPI, db_session: Session, user: User
) -> None:
    added(browser)
    other = signed_in(application, db_session, user)
    added(other, MOZILLA)
    db_session.execute(
        update(UserSession)
        .where(UserSession.id == rows(db_session)[0].session_id)
        .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
    )
    listed = other.get(DEVICES).json()
    assert [(d["service"], d["signed_in"]) for d in listed] == [
        ("mozilla", True),
        ("google", False),
    ]
    assert browser.get(DEVICES).status_code == 401
    signed_in(application, db_session, user)  # a sign-in sweeps expired sessions on the way
    assert [row.endpoint for row in rows(db_session)] == [MOZILLA]


def test_a_users_devices_go_with_them(
    browser: TestClient, db_session: Session, user: User, admin: User
) -> None:
    added(browser)
    remove_user(db_session, user, by=admin)
    assert rows(db_session) == []


# Logs


def test_logs_carry_ids_never_an_endpoint_or_a_key(
    browser: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    body = subscription(MOZILLA)
    with caplog.at_level(logging.DEBUG):
        device = browser.post(DEVICES, json=body).json()
        browser.patch(f"{DEVICES}/{device['id']}", json={"label": "x"})
        browser.post(DEVICES, json=subscription("https://push.example.org/secret-path"))
        device = browser.post(DEVICES, json=subscription(APPLE)).json()
        browser.get(DEVICES)
        browser.delete(f"{DEVICES}/{device['id']}")
    secrets = ("secret", "gAAAAAB", body["keys"]["p256dh"], body["keys"]["auth"])
    events = {getattr(record, "event", None) for record in caplog.records}
    assert {"push_device_added", "push_device_changed", "push_device_removed"} <= events
    for record in caplog.records:
        logged = f"{record.getMessage()} {record.__dict__}"
        for secret in secrets:
            assert secret not in logged, record.getMessage()
