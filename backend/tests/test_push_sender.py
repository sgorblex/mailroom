"""Sending push messages: a fake push service (``httpx.MockTransport`` behind ``safe_fetch``, a
fake resolver) answers each way a real one may, and the device is kept, marked, retried or
deleted accordingly; the job queues its retries; the test push route queues one."""

from __future__ import annotations

import ipaddress
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import select, text, update
from starlette.testclient import TestClient

from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session, seen_session
from mailroom.models import PushSubscription, UserSession
from mailroom.observability.logging_config import LIBRARY_LOGGERS
from mailroom.push import endpoints, sender
from mailroom.push.keys import vapid_key
from mailroom.push.messages import TEST_PUSH
from mailroom.push.payload import PushPayload
from mailroom.push.sealed_key import push_subkey
from mailroom.push.sender import MAX_ATTEMPTS, SafePost, retry_after_seconds, send_push
from mailroom.push.vapid import PUSH_CONTACT_ENV
from mailroom.worker import tasks
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.context import WorkerContext
from tests.test_api_compose import detail
from tests.test_push_crypto import decrypt, jwt_verifies, point, unb64

if TYPE_CHECKING:
    from collections.abc import Callable

    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.models import User
    from mailroom.net.safe_fetch import IpAddress
    from mailroom.worker.context import Mailboxes

pytestmark = pytest.mark.integration

SUBKEY = push_subkey(bytes(range(32)))
PUBLIC = "142.250.180.10"
SECRET_PATH = "/fcm/send/c2VjcmV0LWVuZHBvaW50"
NEWS = PushPayload(
    kind="new_mail",
    title="Ada Lovelace",
    body="Notes on the analytical engine",
    tag="mail:7",
    url="/mail/7",
    data={"account": 1},
)


class PushService:
    """Answers each POST with the next of ``answers`` (the last one repeated), recording them."""

    def __init__(self, *answers: int | httpx.Response | Exception) -> None:
        self.answers = list(answers) or [201]
        self.requests: list[httpx.Request] = []
        self.addresses = [PUBLIC]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, httpx.Response) else httpx.Response(answer)

    async def resolve(self, _host: str) -> list[IpAddress]:
        return [ipaddress.ip_address(address) for address in self.addresses]

    @property
    def post(self) -> SafePost:
        from tests.support.http import streamed

        return SafePost(resolver=self.resolve, transport=streamed(self.handle))


class Browser:
    """A browser's subscription keys, to open what it is sent."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = bytes(range(16, 32))

    def opened(self, request: httpx.Request) -> dict[str, Any]:
        found: dict[str, Any] = json.loads(decrypt(request.content, self.key, self.auth))
        return found


@pytest.fixture(autouse=True)
def _public_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(endpoints, "resolve", lambda _host: [ipaddress.ip_address(PUBLIC)])
    monkeypatch.delenv(endpoints.PUSH_SERVICE_HOSTS_ENV, raising=False)
    monkeypatch.setenv(PUSH_CONTACT_ENV, "https://mail.example.org")


def device(
    db: Session,
    user: User,
    browser: Browser,
    *,
    hide_content: bool = False,
    endpoint: str = f"https://fcm.googleapis.com{SECRET_PATH}",
) -> PushSubscription:
    seen = seen_session(db, create_session(db, user))
    assert seen is not None
    _user, session = seen
    row = PushSubscription(
        user_id=user.id,
        session_id=session.id,
        endpoint=endpoint,
        p256dh=point(browser.key),
        auth=browser.auth,
        hide_content=hide_content,
        last_error="http_500",
        last_error_at=datetime.now(UTC),
    )
    db.add(row)
    db.commit()
    return row


def reread(db: Session, row: PushSubscription) -> PushSubscription | None:
    query = select(PushSubscription).where(PushSubscription.id == row.id)
    return db.scalar(query.execution_options(populate_existing=True))


def push(db: Session, user: User, service: PushService, **kwargs: Any) -> list[sender.Outcome]:
    return send_push(db, SUBKEY, user.id, kwargs.pop("payload", NEWS), post=service.post, **kwargs)


# Sending


def test_a_message_reaches_the_device_encrypted_and_signed(db_session: Session, user: User) -> None:
    browser = Browser()
    row = device(db_session, user, browser)
    service = PushService(201)
    [outcome] = push(db_session, user, service, topic="mail7")
    assert outcome == sender.Outcome(row.id, "ok")
    [request] = service.requests
    assert request.method == "POST"
    assert request.url.path == SECRET_PATH
    assert request.headers["Host"] == "fcm.googleapis.com"
    assert request.headers["TTL"] == "86400"
    assert request.headers["Urgency"] == "normal"
    assert request.headers["Topic"] == "mail7"
    assert request.headers["Content-Encoding"] == "aes128gcm"
    assert request.headers["Content-Type"] == "application/octet-stream"
    assert browser.opened(request) == NEWS.as_json()
    scheme, _, params = request.headers["Authorization"].partition(" ")
    fields = dict(part.strip().split("=", 1) for part in params.split(","))
    key = vapid_key(db_session, SUBKEY)
    assert (scheme, unb64(fields["k"])) == ("vapid", key.public_key)
    assert jwt_verifies(fields["t"], key.public_key)
    claims = json.loads(unb64(fields["t"].split(".")[1]))
    assert (claims["aud"], claims["sub"]) == (
        "https://fcm.googleapis.com",
        "https://mail.example.org",
    )
    kept = reread(db_session, row)
    assert kept is not None
    assert kept.last_ok_at is not None
    assert (kept.last_error, kept.last_error_at) == (None, None)


def test_a_device_that_hides_content_gets_the_generic_message(
    db_session: Session, user: User
) -> None:
    browser = Browser()
    device(db_session, user, browser, hide_content=True)
    service = PushService(201)
    push(db_session, user, service)
    opened = browser.opened(service.requests[0])
    assert (opened["title"], opened["body"], opened["data"], opened["hidden"]) == ("", "", {}, True)
    assert b"Ada" not in service.requests[0].content


def test_only_the_devices_asked_for_and_with_a_live_session_get_it(
    db_session: Session, user: User
) -> None:
    first = device(db_session, user, Browser())
    second = device(db_session, user, Browser(), endpoint="https://web.push.apple.com/QGsecret")
    expired = device(db_session, user, Browser(), endpoint="https://fcm.googleapis.com/fcm/x")
    db_session.execute(
        update(UserSession)
        .where(UserSession.id == expired.session_id)
        .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
    )
    db_session.commit()
    service = PushService(201)
    assert [o.device_id for o in push(db_session, user, service)] == [first.id, second.id]
    service = PushService(201)
    assert [
        o.device_id for o in push(db_session, user, service, device_ids=[second.id, expired.id])
    ] == [second.id]
    assert len(service.requests) == 1


@pytest.mark.parametrize("status", [404, 410])
def test_a_subscription_the_service_no_longer_has_is_deleted(
    db_session: Session, user: User, status: int
) -> None:
    row = device(db_session, user, Browser())
    [outcome] = push(db_session, user, PushService(status))
    assert outcome.result == "gone"
    assert reread(db_session, row) is None


@pytest.mark.parametrize(
    ("status", "code"), [(413, "http_413"), (400, "http_400"), (403, "http_403")]
)
def test_a_refusal_is_recorded_and_not_tried_again(
    db_session: Session, user: User, status: int, code: str
) -> None:
    row = device(db_session, user, Browser())
    service = PushService(status)
    [outcome] = push(db_session, user, service)
    assert outcome == sender.Outcome(row.id, "error", code)
    kept = reread(db_session, row)
    assert kept is not None
    assert kept.last_error == code
    assert kept.last_error_at is not None
    assert len(service.requests) == 1


def test_429_and_5xx_are_tried_again_then_given_up(db_session: Session, user: User) -> None:
    row = device(db_session, user, Browser())
    busy = httpx.Response(429, headers={"Retry-After": "40"})
    [outcome] = push(db_session, user, PushService(busy))
    assert outcome == sender.Outcome(row.id, "retry", "http_429", 40)
    [outcome] = push(db_session, user, PushService(503), attempt=2)
    assert outcome == sender.Outcome(row.id, "retry", "http_503", 120)
    kept = reread(db_session, row)
    assert kept is not None
    assert kept.last_error == "http_500"  # as it was: nothing recorded while retrying
    [outcome] = push(db_session, user, PushService(502), attempt=MAX_ATTEMPTS)
    assert outcome == sender.Outcome(row.id, "error", "http_502")
    kept = reread(db_session, row)
    assert kept is not None
    assert kept.last_error == "http_502"


def test_no_answer_in_time_is_tried_again_then_given_up(db_session: Session, user: User) -> None:
    row = device(db_session, user, Browser())
    timeout = httpx.ReadTimeout("slow")
    [outcome] = push(db_session, user, PushService(timeout))
    assert outcome == sender.Outcome(row.id, "retry", "timeout", 30)
    [outcome] = push(db_session, user, PushService(timeout), attempt=MAX_ATTEMPTS)
    assert outcome == sender.Outcome(row.id, "error", "timeout")


def test_a_redirect_is_not_followed(db_session: Session, user: User) -> None:
    row = device(db_session, user, Browser())
    service = PushService(httpx.Response(307, headers={"Location": "https://10.0.0.1/"}))
    [outcome] = push(db_session, user, service)
    assert outcome == sender.Outcome(row.id, "error", "redirect")
    assert len(service.requests) == 1


def test_a_host_that_turned_private_or_unlisted_is_refused_at_send_time(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = device(db_session, user, Browser())
    service = PushService(201)
    service.addresses = ["10.1.2.3"]
    [outcome] = push(db_session, user, service)
    assert outcome == sender.Outcome(row.id, "error", "address")
    added = "push.example.org"
    monkeypatch.setenv(endpoints.PUSH_SERVICE_HOSTS_ENV, added)
    other = device(db_session, user, Browser(), endpoint=f"https://{added}/p/1")
    monkeypatch.setenv(endpoints.PUSH_SERVICE_HOSTS_ENV, "")
    service = PushService(201)
    [outcome] = push(db_session, user, service, device_ids=[other.id])
    assert outcome == sender.Outcome(other.id, "error", "service_unknown")
    assert service.requests == []


def test_nothing_is_sent_without_the_secrets_key(db_session: Session, user: User) -> None:
    device(db_session, user, Browser())
    service = PushService(201)
    assert send_push(db_session, None, user.id, NEWS, post=service.post) == []
    assert service.requests == []


def test_logs_carry_ids_and_codes_never_the_endpoint_keys_or_payload(
    db_session: Session, user: User, caplog: pytest.LogCaptureFixture
) -> None:
    browser = Browser()
    ok = device(db_session, user, browser)
    device(db_session, user, Browser(), endpoint="https://web.push.apple.com/QGsecret")
    device(db_session, user, Browser(), endpoint="https://fcm.googleapis.com/fcm/gone")
    service = PushService(201, 429, 410)
    with caplog.at_level(logging.DEBUG, logger="mailroom"):
        push(db_session, user, service)
    logged = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    for secret in ("c2VjcmV0", "QGsecret", "fcm/gone", "Ada", "analytical", "mail:7"):
        assert secret not in logged
    assert point(browser.key).hex() not in logged
    events = [r.getMessage() for r in caplog.records if r.name == "mailroom.push.sender"]
    assert events == ["push_sent", "push_retry", "push_gone"]
    sent = next(r for r in caplog.records if r.getMessage() == "push_sent")
    assert (sent.user_id, sent.device_id) == (user.id, ok.id)
    # httpx names the URL it requests at INFO: the app keeps its logger at WARNING.
    assert LIBRARY_LOGGERS["httpx"] >= logging.WARNING


def test_one_devices_failure_leaves_the_others_sent_and_retried(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = device(db_session, user, Browser())
    broken = device(db_session, user, Browser(), endpoint="https://web.push.apple.com/QGsecret")
    last = device(db_session, user, Browser(), endpoint="https://fcm.googleapis.com/fcm/x")
    encrypt = sender.encrypt

    def failing(plaintext: bytes, p256dh: bytes, auth: bytes) -> bytes:
        if p256dh == broken.p256dh:
            raise ValueError("web.push.apple.com")
        return encrypt(plaintext, p256dh, auth)

    monkeypatch.setattr(sender, "encrypt", failing)
    outcomes = push(db_session, user, PushService(503, 201))
    assert [(o.device_id, o.result, o.code) for o in outcomes] == [
        (first.id, "retry", "http_503"),
        (broken.id, "error", "internal"),
        (last.id, "ok", None),
    ]
    marked = reread(db_session, broken)
    assert marked is not None
    assert marked.last_error == "internal"


def test_retry_after_is_seconds_or_a_date_kept_within_bounds() -> None:
    now = datetime(2026, 11, 26, 12, 0, tzinfo=UTC)
    assert retry_after_seconds(None) is None
    assert retry_after_seconds("120") == 120
    assert retry_after_seconds("0") == 5
    assert retry_after_seconds("999999") == 900
    assert retry_after_seconds("Thu, 26 Nov 2026 12:01:00 GMT", now) == 60
    assert retry_after_seconds("soon") is None


# The job


def queued(db: Session) -> list[tuple[dict[str, Any], datetime | None]]:
    query = text(
        f"SELECT args, scheduled_at FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs "
        "WHERE task_name = 'send_push' AND status = 'todo' ORDER BY id"
    )
    return [(row[0], row[1]) for row in db.execute(query)]


@pytest.fixture
def worker(
    sessions: sessionmaker[Session], mailboxes: Mailboxes, monkeypatch: pytest.MonkeyPatch
) -> Callable[[PushService], None]:
    """The worker's context with the push key, and its pushes going to the given service."""
    context = WorkerContext(sessions, mailboxes, SUBKEY)
    monkeypatch.setattr(tasks, "worker_context", lambda: context)

    def use(service: PushService) -> None:
        monkeypatch.setattr(sender, "SafePost", lambda: service.post)

    return use


def test_the_job_queues_a_retry_for_the_device_that_must_wait(
    db_session: Session, user: User, worker: Callable[[PushService], None]
) -> None:
    waits = device(db_session, user, Browser())
    took = device(db_session, user, Browser(), endpoint="https://web.push.apple.com/QGsecret")
    worker(PushService(httpx.Response(429, headers={"Retry-After": "60"}), 201))
    before = datetime.now(UTC)
    tasks.send_push(user.id, TEST_PUSH, urgency="high")
    [(args, at)] = queued(db_session)
    assert args == {
        "user_id": user.id,
        "push": TEST_PUSH,
        "device_ids": [waits.id],
        "urgency": "high",
        "topic": None,
        "attempt": 2,
    }
    assert at is not None
    assert before + timedelta(seconds=55) < at < before + timedelta(seconds=70)
    kept = reread(db_session, took)
    assert kept is not None
    assert kept.last_ok_at is not None
    service = PushService(201)
    worker(service)
    tasks.send_push(**args)
    kept = reread(db_session, waits)
    assert kept is not None
    assert kept.last_ok_at is not None
    assert service.requests[0].headers["Urgency"] == "high"


def test_the_job_takes_no_mailbox_lock(db_session: Session, user: User) -> None:
    tasks.defer_push(db_session, user_id=user.id, push=TEST_PUSH)
    query = text(
        f"SELECT lock, queueing_lock FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs "
        "WHERE task_name = 'send_push'"
    )
    assert db_session.execute(query).all() == [(None, None)]
    with pytest.raises(ValueError, match="Topic"):
        tasks.defer_push(db_session, user_id=user.id, push=TEST_PUSH, topic="not a topic!")


# The test push


@pytest.fixture
def signed_in(
    api_client: TestClient,
    application: FastAPI,
    db_session: Session,
    user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[TestClient, PushSubscription]:
    """A browser signed in as ``user`` with a device of its own."""
    _ = api_client
    monkeypatch.setattr(application.state, "push_subkey", SUBKEY)
    from mailroom.api.routes.push import push_test_limit

    monkeypatch.setattr(application.state, "push_test_limit", push_test_limit())
    token = create_session(db_session, user)
    browser = TestClient(application, base_url="https://testserver")
    browser.cookies.set(SESSION_COOKIE_NAME, token)
    seen = seen_session(db_session, token)
    assert seen is not None
    _user, session = seen
    row = PushSubscription(
        user_id=user.id,
        session_id=session.id,
        endpoint=f"https://fcm.googleapis.com{SECRET_PATH}",
        p256dh=point(Browser().key),
        auth=bytes(16),
    )
    db_session.add(row)
    db_session.commit()
    return browser, row


def test_a_test_push_is_queued_for_the_device_at_high_urgency(
    db_session: Session, signed_in: tuple[TestClient, PushSubscription], user: User
) -> None:
    browser, row = signed_in
    for path in (f"/api/v1/me/push/devices/{row.id}/test", "/api/v1/me/push/devices/current/test"):
        response = browser.post(path)
        assert response.status_code == 202, response.text
        answer = response.json()
        assert answer["device_id"] == row.id
        assert answer["queued_at"]
    jobs = queued(db_session)
    assert len(jobs) == 2
    args = jobs[0][0]
    assert (args["user_id"], args["device_ids"], args["urgency"]) == (user.id, [row.id], "high")
    assert args["push"] == {"kind": "test"}


def test_test_pushes_are_limited_per_user(
    signed_in: tuple[TestClient, PushSubscription],
) -> None:
    browser, row = signed_in
    path = f"/api/v1/me/push/devices/{row.id}/test"
    for _ in range(5):
        assert browser.post(path).status_code == 202
    assert detail(browser.post(path)) == (429, "push_test_limited")


def test_a_test_push_needs_a_signed_in_device_of_the_users_own(
    db_session: Session,
    signed_in: tuple[TestClient, PushSubscription],
    application: FastAPI,
    user: User,
) -> None:
    browser, row = signed_in
    other = device(db_session, user, Browser(), endpoint="https://web.push.apple.com/QGsecret")
    db_session.execute(
        update(UserSession)
        .where(UserSession.id == other.session_id)
        .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
    )
    db_session.commit()
    assert detail(browser.post(f"/api/v1/me/push/devices/{other.id}/test")) == (
        409,
        "push_device_signed_out",
    )
    assert browser.post("/api/v1/me/push/devices/999999/test").status_code == 404
    bare = TestClient(application, base_url="https://testserver")
    bare.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    assert bare.post("/api/v1/me/push/devices/current/test").status_code == 404
    assert queued(db_session) == []
    _ = row


def test_a_test_push_to_a_device_a_key_replacement_took_is_not_found(
    db_session: Session,
    signed_in: tuple[TestClient, PushSubscription],
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    browser, row = signed_in
    vapid_key(db_session, SUBKEY)
    monkeypatch.setattr(application.state, "push_subkey", push_subkey(bytes(32)))
    assert browser.post(f"/api/v1/me/push/devices/{row.id}/test").status_code == 404
    assert reread(db_session, row) is None
    assert queued(db_session) == []
