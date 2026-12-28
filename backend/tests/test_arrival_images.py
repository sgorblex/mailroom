"""Remote images fetched as mail arrives (``mailroom.mail.arrival_images``): the index sync queueing
``note_images`` for the mail whose images the user has fetched, the job writing them down against
the test Dovecot (those tests are skipped without it), their fetch on an ``httpx.MockTransport``,
and the image proxy answering from the copies without asking the sender's server."""

from __future__ import annotations

import re
import time
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, cast

import httpx
import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import OperationalError

from mailroom.accounts.store import load_accounts, user_store
from mailroom.api.routes.mail import images as images_route
from mailroom.auth.users import create_user
from mailroom.mail import arrival_images
from mailroom.mail.arrival_images import (
    KEPT,
    MAX_IMAGES,
    RETRIES,
    any_due,
    copy_of,
    fetch_due,
    prune,
    queue_arrivals,
    want,
)
from mailroom.mail.image_proxy import MAX_IMAGE_BYTES, PROXY_PATH, image_token
from mailroom.mail.remote_senders import remember
from mailroom.models import MailIndexFolder, RemoteImageCopy, User
from mailroom.worker import tasks
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom.worker.context import WorkerContext
from mailroom_core import mail as core
from mailroom_core.mail import MailError, indexed_messages
from mailroom_core.testing import create_folders
from tests.conftest import PASSWORD
from tests.support.mail import mail_servers_ssl_context
from tests.test_api_accounts import new_account
from tests.test_api_mail import Mailbox, endpoint
from tests.test_image_proxy import GIF, KEY, PNG, URL, offline, unreachable
from tests.test_mail_index_sync import synced

if TYPE_CHECKING:
    from collections.abc import Callable

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.worker.context import Mailboxes
    from mailroom_core.testing import ImapTestServer

pytestmark = pytest.mark.integration

NOW = datetime(2026, 12, 25, 12, tzinfo=UTC)
PIXEL = "https://images.example.org/open.gif?u=reader"
NEWS = "news@shop.example"


def job_args(db: Session, name: str) -> list[dict[str, Any]]:
    query = text(
        f"SELECT args FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs "
        "WHERE task_name = :name AND status = 'todo' ORDER BY id"
    )
    return [row[0] for row in db.execute(query, {"name": name})]


def copies(db: Session, user: User) -> dict[str | None, RemoteImageCopy]:
    """The user's rows by the URL they wait on."""
    db.expire_all()
    rows = db.scalars(select(RemoteImageCopy).where(RemoteImageCopy.user_id == user.id))
    return {row.url: row for row in rows}


def only(db: Session, user: User) -> RemoteImageCopy:
    [row] = copies(db, user).values()
    return row


def answers(status: int, content: bytes = b"") -> tuple[list[str], Callable[[httpx.Request], Any]]:
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url.raw_path, "ascii"))
        return httpx.Response(status, content=content)

    return asked, handler


@pytest.fixture
def show(
    application: FastAPI, api_client: TestClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> Callable[..., httpx.Response]:
    """The user shows the image at a URL: the proxy's answer."""
    monkeypatch.setattr(application.state, "image_key", KEY)

    def shown(url: str = URL, *, held: bool = False) -> httpx.Response:
        token = image_token(KEY, user.id, url, time.time(), held=held)
        return api_client.get(f"{PROXY_PATH}{token}")

    return shown


# The copies


def test_a_shown_image_comes_from_its_copy_and_the_server_is_not_asked(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL, URL], NOW)
    assert any_due(db_session, NOW)
    assert fetch_due(db_session, NOW)
    assert not fetch_due(db_session, NOW)
    assert len(asked) == 1
    row = only(db_session, user)
    assert (row.url, row.content, row.size, row.kept_until) == (None, PNG, len(PNG), NOW + KEPT)

    offline(monkeypatch, unreachable)
    answer = show()
    assert (answer.status_code, answer.content) == (200, PNG)
    assert answer.headers["Content-Type"] == "image/png"
    assert answer.headers["Content-Security-Policy"] == "default-src 'none'; sandbox"


def test_an_image_that_cannot_be_kept_is_not_asked_for_when_it_is_shown(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _asked, handler = answers(200, b"<html>opened</html>")
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)
    fetch_due(db_session, NOW)
    offline(monkeypatch, unreachable)
    answer = show()
    assert (answer.status_code, answer.json()["detail"]["code"]) == (502, "image_not_raster")


def test_an_unavailable_image_is_tried_again_and_then_given_up(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, handler = answers(503)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)
    now = NOW
    for wait in RETRIES:
        assert fetch_due(db_session, now)
        assert only(db_session, user).due_at == now + wait
        assert not any_due(db_session, now)
        # Between two tries too: the server must not learn that the message was opened.
        assert show().json()["detail"]["code"] == "image_unavailable"
        now += wait
    assert fetch_due(db_session, now)
    assert only(db_session, user).due_at is None
    assert show().status_code == 502
    assert len(asked) == len(RETRIES) + 1

    # New mail showing it has it fetched again.
    _asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], now)
    assert fetch_due(db_session, now)
    assert show().content == PNG


def test_an_image_shown_before_its_fetch_is_fetched_once_for_both(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)
    assert show().content == PNG
    assert show().content == PNG
    assert not fetch_due(db_session, NOW)
    assert len(asked) == 1


def test_an_image_of_no_arrival_is_fetched_each_time_and_not_kept(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    assert show().content == PNG
    assert show().content == PNG
    assert len(asked) == 2
    assert copies(db_session, user) == {}


def test_an_image_shown_by_later_mail_is_kept_longer_and_refreshed_once_old(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)
    fetch_due(db_session, NOW)

    soon = NOW + timedelta(hours=1)
    want(db_session, user.id, [URL], soon)
    assert not any_due(db_session, soon)
    assert only(db_session, user).kept_until == soon + KEPT

    later = NOW + timedelta(days=7)
    want(db_session, user.id, [URL], later)
    _asked, handler = answers(404)
    offline(monkeypatch, handler)
    assert fetch_due(db_session, later)
    held = copy_of(db_session, user.id, URL)
    assert held is not None
    assert held.image is not None  # a failure costs no copy there was
    assert held.image.content == PNG


def test_copies_go_in_time_and_past_the_users_share(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    monkeypatch.setattr(arrival_images, "MAX_USER_BYTES", 2 * len(PNG))
    urls = [f"https://images.example.org/{n}.png" for n in range(3)]
    for hours, url in enumerate(urls):
        now = NOW + timedelta(hours=hours)
        want(db_session, user.id, [url], now)
        fetch_due(db_session, now)
    assert copy_of(db_session, user.id, urls[0]) is None
    assert copy_of(db_session, user.id, urls[1]) is not None
    assert copy_of(db_session, user.id, urls[2]) is not None

    assert prune(db_session, NOW + KEPT + timedelta(hours=1)) == 1
    assert copy_of(db_session, user.id, urls[1]) is None


def test_a_day_fetches_so_much_for_a_user_and_no_more(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _asked, handler = answers(200, PNG + b"\x00" * MAX_IMAGE_BYTES)
    offline(monkeypatch, handler)
    monkeypatch.setattr(arrival_images, "MAX_DAY_BYTES", MAX_IMAGE_BYTES)
    monkeypatch.setattr(arrival_images, "FETCHED_AT_ONCE", 1)
    want(db_session, user.id, [URL, PIXEL], NOW)
    assert fetch_due(db_session, NOW)  # too large: read up to the cap all the same
    assert not any_due(db_session, NOW)
    assert not fetch_due(db_session, NOW)
    assert fetch_due(db_session, NOW + timedelta(days=1, minutes=1))


# The user's choice


def test_what_a_failed_fetch_read_counts_too(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    page = b"<html>" + b"x" * 1000
    for status in (200, 404):
        _asked, handler = answers(status, page)
        offline(monkeypatch, handler)
        url = f"https://images.example.org/{status}"
        want(db_session, user.id, [url], NOW)
        assert fetch_due(db_session, NOW)
    sizes = {row.size for row in copies(db_session, user).values()}
    assert sizes == {len(page)}
    # The second one's next try adds to it.
    later = NOW + RETRIES[0]
    assert fetch_due(db_session, later)
    monkeypatch.setattr(arrival_images, "MAX_DAY_BYTES", 3 * len(page))
    want(db_session, user.id, [URL], later)
    assert not any_due(db_session, later)
    monkeypatch.setattr(arrival_images, "MAX_DAY_BYTES", 3 * len(page) + 1)
    assert any_due(db_session, later)


@pytest.mark.parametrize("kept", [False, True])
def test_mail_after_mail_showing_a_failing_image_adds_up(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch, kept: bool
) -> None:
    if kept:  # a copy from days ago, which a failure leaves
        _asked, handler = answers(200, PNG)
        offline(monkeypatch, handler)
        want(db_session, user.id, [URL], NOW - timedelta(days=3))
        fetch_due(db_session, NOW - timedelta(days=3))
    page = b"<html>" + b"x" * 1000
    _asked, handler = answers(200, page)
    offline(monkeypatch, handler)
    for minutes in range(3):
        now = NOW + timedelta(minutes=minutes)
        want(db_session, user.id, [URL], now)
        assert fetch_due(db_session, now)
        row = only(db_session, user)
        assert (row.size, row.content) == ((minutes + 1) * len(page), PNG if kept else None)
    monkeypatch.setattr(arrival_images, "MAX_DAY_BYTES", 3 * len(page))
    want(db_session, user.id, [URL], now)
    assert not any_due(db_session, now)
    # A day on, it starts again.
    later = now + timedelta(days=1)
    assert fetch_due(db_session, later)
    assert only(db_session, user).size == len(page)


def test_new_mail_showing_a_failed_image_has_it_fetched_at_once(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _asked, handler = answers(503)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)
    fetch_due(db_session, NOW)
    soon = NOW + timedelta(minutes=1)
    assert not any_due(db_session, soon)
    want(db_session, user.id, [URL], soon)
    assert any_due(db_session, soon)


def test_users_images_are_fetched_in_turn(
    db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = create_user(db_session, "someone-else", PASSWORD)
    asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    monkeypatch.setattr(arrival_images, "FETCHED_AT_ONCE", 2)
    want(db_session, user.id, [f"https://images.example.org/{n}.png" for n in range(5)], NOW)
    later = NOW + timedelta(minutes=1)
    want(db_session, other.id, [URL], later)
    assert fetch_due(db_session, later)
    assert "/logo.png?u=reader" in asked


def test_a_fetched_image_is_shown_though_it_cannot_be_kept(
    db_session: Session,
    user: User,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _asked, handler = answers(200, PNG)
    offline(monkeypatch, handler)
    want(db_session, user.id, [URL], NOW)

    def broken(*_args: object) -> None:
        raise OperationalError("UPDATE", {}, Exception("gone"))

    monkeypatch.setattr(images_route, "keep", broken)
    assert show().content == PNG


def test_the_user_picks_whose_images_are_fetched_on_arrival(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    route = "/api/v1/auth/me/images-on-arrival"
    assert user_client.get("/api/v1/auth/me").json()["user"]["images_on_arrival"] == "trusted"
    want(db_session, user.id, [URL], NOW)
    db_session.commit()
    for choice, left in (("everyone", 1), ("off", 0)):
        answer = user_client.put(route, json={"images_on_arrival": choice})
        assert (answer.status_code, answer.json()["images_on_arrival"]) == (200, choice)
        assert len(copies(db_session, user)) == left
    for body in ({"images_on_arrival": "spam"}, {"images_on_arrival": None}, {}):
        assert user_client.put(route, json=body).status_code == 422


def test_turning_the_image_proxy_off_drops_the_copies(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    want(db_session, user.id, [URL], NOW)
    db_session.commit()
    user_client.put("/api/v1/auth/me/image-proxy", json={"image_proxy": False})
    assert copies(db_session, user) == {}
    assert arrival_images.mode_of(db_session, user.id) == "off"


# From the mailbox


@pytest.fixture
def mailbox(
    numbered_accounts: None,
    user_client: TestClient,
    imap_server: ImapTestServer,
    application: FastAPI,
    sessions: sessionmaker[Session],
    mailboxes: Mailboxes,
    monkeypatch: pytest.MonkeyPatch,
) -> Mailbox:
    """The user's account ``work``, whose authentication server is ``mx.example``; the tasks run
    in the test's transaction."""
    _ = numbered_accounts
    monkeypatch.delenv("MAILROOM_FEATURES", raising=False)
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    monkeypatch.setattr(tasks, "worker_context", lambda: WorkerContext(sessions, mailboxes))
    login = imap_server.unique_user("arrival")
    create_folders(imap_server, login, "Sent", "Shop")
    account = new_account(login=login, password=imap_server.password, imap=endpoint(imap_server))
    added = user_client.post("/api/v1/accounts", json=account | {"authserv_id": "mx.example"})
    assert added.status_code == 201, added.text
    return Mailbox(user_client, imap_server, login)


def newsletter(*urls: str, sender: str = NEWS, dmarc: str = "pass") -> str:
    images = "".join(f'<img src="{url}">' for url in urls)
    return (
        f"Authentication-Results: mx.example; dmarc={dmarc} header.from={sender.split('@')[1]}\r\n"
        f"From: Shop <{sender}>\r\nTo: me@example.org\r\nSubject: Offers\r\n"
        "MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"
        f"<p>Offers</p>{images}\r\n"
    )


def noted(db: Session) -> list[dict[str, Any]]:
    return job_args(db, tasks.NOTE_IMAGES)


def test_new_mail_of_a_sender_always_shown_has_its_images_fetched(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remember(db_session, user.id, NEWS)
    mailbox.seed(newsletter(URL))
    synced(db_session, mailboxes, user, 1)
    assert noted(db_session) == []  # a first sync: nothing is new mail

    mailbox.seed(newsletter(URL, PIXEL, "cid:logo", "https://e.org/" + "a" * 3000))
    mailbox.seed(newsletter(URL, sender="stranger@else.example"))
    synced(db_session, mailboxes, user, 1)
    [job] = noted(db_session)
    tasks.note_images(**job)
    assert set(copies(db_session, user)) == {URL, PIXEL}
    assert job_args(db_session, tasks.FETCH_IMAGES) == [{}]

    asked, handler = answers(200, GIF)
    offline(monkeypatch, handler)
    tasks.fetch_images()
    assert sorted(asked) == ["/logo.png?u=reader", "/open.gif?u=reader"]
    offline(monkeypatch, unreachable)
    assert show(PIXEL).content == GIF


def test_a_forged_sender_always_shown_has_nothing_fetched(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    remember(db_session, user.id, NEWS)
    synced(db_session, mailboxes, user, 1)
    mailbox.seed(newsletter(URL, dmarc="fail"))
    synced(db_session, mailboxes, user, 1)
    [job] = noted(db_session)
    tasks.note_images(**job)
    assert copies(db_session, user) == {}
    assert job_args(db_session, tasks.FETCH_IMAGES) == []


def test_everyone_means_any_sender_but_not_sent_mail_nor_with_the_proxy_off(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    mailbox.client.put("/api/v1/auth/me/images-on-arrival", json={"images_on_arrival": "everyone"})
    for folder in ("INBOX", "Sent"):
        synced(db_session, mailboxes, user, 1, folder)
        mailbox.seed(newsletter(URL, sender="stranger@else.example", dmarc="fail"), folder)
        synced(db_session, mailboxes, user, 1, folder)
    [job] = noted(db_session)

    mailbox.client.put("/api/v1/auth/me/image-proxy", json={"image_proxy": False})
    tasks.note_images(**job)  # switched off since it was queued
    assert copies(db_session, user) == {}
    mailbox.seed(newsletter(URL))
    synced(db_session, mailboxes, user, 1)
    assert len(noted(db_session)) == 1

    mailbox.client.put("/api/v1/auth/me/image-proxy", json={"image_proxy": True})
    tasks.note_images(**job)
    assert set(copies(db_session, user)) == {URL}


def test_a_message_moved_away_meanwhile_has_nothing_fetched_from_where_it_was(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    remember(db_session, user.id, NEWS)
    synced(db_session, mailboxes, user, 1)
    mailbox.seed(newsletter(URL))
    synced(db_session, mailboxes, user, 1)
    [job] = noted(db_session)
    mailbox.organize("move", refs=[job["ref"]], folder="Shop")
    tasks.note_images(**job)
    assert copies(db_session, user) == {}


def test_a_message_whose_server_did_not_answer_is_read_once_more(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    remember(db_session, user.id, NEWS)
    synced(db_session, mailboxes, user, 1)
    mailbox.seed(newsletter(URL))
    synced(db_session, mailboxes, user, 1)
    [job] = noted(db_session)

    def unanswered(*_args: object, **_kwargs: object) -> None:
        raise MailError("unreachable")

    with monkeypatch.context() as patched:
        patched.setattr(core, "read_message", unanswered)
        tasks.note_images(**job)
        [_first, retry] = noted(db_session)
        assert retry == job | {"again": True}
        tasks.note_images(**retry)
        assert len(noted(db_session)) == 2  # once more, not for ever
    tasks.note_images(**retry)
    assert set(copies(db_session, user)) == {URL}


def test_a_message_has_so_many_images_fetched_ahead(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    remember(db_session, user.id, NEWS)
    synced(db_session, mailboxes, user, 1)
    urls = [f"https://images.example.org/{n}.png" for n in range(MAX_IMAGES + 5)]
    mailbox.seed(newsletter(*urls))
    synced(db_session, mailboxes, user, 1)
    [job] = noted(db_session)
    tasks.note_images(**job)
    assert set(copies(db_session, user)) == set(urls[:MAX_IMAGES])


def test_old_mail_moved_in_is_no_new_mail(
    db_session: Session, user: User, mailbox: Mailbox, mailboxes: Mailboxes
) -> None:
    remember(db_session, user.id, NEWS)
    uid = mailbox.seed(newsletter(URL))
    row = synced(db_session, mailboxes, user, 1)
    revision = load_accounts(user_store(mailboxes.engine, user.id)).revision
    with mailboxes.lease(user.id, revision) as connections:
        assert row.uid_validity is not None
        found = indexed_messages(connections, 1, "INBOX", [uid], uid_validity=row.uid_validity)
    now = datetime.now(UTC)
    assert queue_arrivals(db_session, user.id, 1, None, found, now + timedelta(days=2)) == 0
    assert queue_arrivals(db_session, user.id, 1, "junk", found, now) == 0
    assert queue_arrivals(db_session, user.id, 1, None, found, now) == 1


# Shown without asking


def fetched(db: Session, monkeypatch: pytest.MonkeyPatch, content: bytes = GIF) -> None:
    """Run the arrival jobs queued, every image's server answering ``content``."""
    for job in noted(db):
        tasks.note_images(**job)
    offline(monkeypatch, answers(200, content)[1])
    tasks.fetch_images()
    offline(monkeypatch, unreachable)


def html(mailbox: Mailbox, ref: str) -> tuple[int, httpx.Response]:
    """The check's status and the document, as the client asks for a held message's."""
    path = f"/api/v1/mail/messages/{ref}/html"
    check = mailbox.client.get(f"{path}/check", params={"remote": "held"})
    if check.status_code != 204:
        assert (check.status_code, check.json()["detail"]["code"]) == (409, "images_not_held")
    return check.status_code, mailbox.client.get(path, params={"remote": "held"})


def held(mailbox: Mailbox, ref: str) -> bool:
    return cast("bool", mailbox.get(f"/messages/{ref}")["remote_held"])


def everyone(mailbox: Mailbox) -> None:
    mailbox.client.put("/api/v1/auth/me/images-on-arrival", json={"images_on_arrival": "everyone"})


def test_a_message_whose_images_are_all_held_shows_them_from_the_copies_alone(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    everyone(mailbox)
    synced(db_session, mailboxes, user, 1)
    too_long = "https://e.org/" + "a" * 3000  # never shown by the proxy: not waited for
    mailbox.seed(newsletter(URL, PIXEL, too_long, sender="stranger@else.example"))
    [ref] = mailbox.refs()
    synced(db_session, mailboxes, user, 1)
    assert not held(mailbox, ref)
    status, page = html(mailbox, ref)
    assert (status, PROXY_PATH in page.text) == (409, False)
    assert "img-src data:;" in page.headers["content-security-policy"]

    fetched(db_session, monkeypatch)
    assert held(mailbox, ref)
    status, page = html(mailbox, ref)
    assert status == 204
    assert "img-src data: 'self';" in page.headers["content-security-policy"]
    sources = re.findall(r'src="([^"]+)"', page.text)
    assert len(sources) == 2
    for source in sources:
        assert mailbox.client.get(source).content == GIF

    # Gone since the document was made: broken, and still nothing fetched (``unreachable``).
    db_session.execute(delete(RemoteImageCopy))
    db_session.flush()
    answer = mailbox.client.get(sources[0])
    assert (answer.status_code, answer.json()["detail"]["code"]) == (502, "image_unavailable")
    assert not held(mailbox, ref)
    assert html(mailbox, ref)[0] == 409


def test_an_image_that_waits_is_missing_and_one_that_failed_is_not(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    show: Callable[..., httpx.Response],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    everyone(mailbox)
    synced(db_session, mailboxes, user, 1)
    mailbox.seed(newsletter(URL))
    [ref] = mailbox.refs()
    synced(db_session, mailboxes, user, 1)
    want(db_session, user.id, [URL], NOW)
    offline(monkeypatch, unreachable)
    assert not held(mailbox, ref)
    assert show(held=True).status_code == 502

    fetched(db_session, monkeypatch, b"<html>no image</html>")
    assert only(db_session, user).problem == "image_not_raster"
    assert held(mailbox, ref)


@pytest.mark.parametrize("why", ["junk", "unknown folder", "trusted", "off", "proxy off"])
def test_held_images_are_still_asked_about(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    monkeypatch: pytest.MonkeyPatch,
    why: str,
) -> None:
    everyone(mailbox)
    synced(db_session, mailboxes, user, 1)
    mailbox.seed(newsletter(URL))
    [ref] = mailbox.refs()
    synced(db_session, mailboxes, user, 1)
    fetched(db_session, monkeypatch)
    assert held(mailbox, ref)

    folder = select(MailIndexFolder).where(MailIndexFolder.path == "INBOX")
    if why == "junk":
        db_session.scalars(folder).one().role = "junk"
    elif why == "unknown folder":
        db_session.delete(db_session.scalars(folder).one())
    elif why == "proxy off":
        mailbox.client.put("/api/v1/auth/me/image-proxy", json={"image_proxy": False})
    else:
        mailbox.client.put("/api/v1/auth/me/images-on-arrival", json={"images_on_arrival": why})
    db_session.flush()
    assert not held(mailbox, ref)
    assert html(mailbox, ref)[0] == 409
