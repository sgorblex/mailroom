"""Read receipts that come back for the user's own mail (``mailroom.mail.returned_receipts``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select, update

from mailroom.mail import returned_receipts
from mailroom.models import MailIndexMessage, ReceiptAnswered, ReceiptReturned
from mailroom_core.testing import create_folders
from tests.support.mail import mail_servers_ssl_context
from tests.test_api_accounts import new_account
from tests.test_api_mail import MAIL, Mailbox, endpoint
from tests.test_mail_index_sync import synced

if TYPE_CHECKING:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import Session

    from mailroom.models import User
    from mailroom.worker.context import Mailboxes
    from mailroom_core.testing import ImapTestServer

pytestmark = pytest.mark.integration

ME = "me@example.org"
ASKING = "<contract@example.org>"


@pytest.fixture
def mailbox(
    numbered_accounts: None,
    user_client: TestClient,
    imap_server: ImapTestServer,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> Mailbox:
    _ = numbered_accounts
    monkeypatch.delenv("MAILROOM_FEATURES", raising=False)
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    login = imap_server.unique_user("returned")
    create_folders(imap_server, login, "Sent", "Junk")
    account = new_account(login=login, password=imap_server.password, imap=endpoint(imap_server))
    added = user_client.post(
        "/api/v1/accounts", json=account | {"identities": [{"address": ME, "default": True}]}
    )
    assert added.status_code == 201, added.text
    return Mailbox(user_client, imap_server, login)


def contract(*, asks: bool = True, message_id: str = ASKING) -> str:
    asked = f"Disposition-Notification-To: {ME}\r\n" if asks else ""
    return (
        f"From: {ME}\r\nTo: Ana <Ana@example.org>\r\nBcc: bo@example.org\r\n"
        f"Subject: Contract\r\nMessage-ID: {message_id}\r\n{asked}"
        "Content-Type: text/plain\r\n\r\nPlease read.\r\n"
    )


def receipt(sender: str, disposition: str = "displayed", about: str = ASKING) -> str:
    return (
        f"From: {sender}\r\nTo: {ME}\r\nSubject: Read: Contract\r\nMIME-Version: 1.0\r\n"
        "Content-Type: multipart/report; report-type=disposition-notification; boundary=b\r\n\r\n"
        "--b\r\nContent-Type: text/plain\r\n\r\nIt was opened.\r\n"
        "--b\r\nContent-Type: message/disposition-notification\r\n\r\n"
        f"Final-Recipient: rfc822;{sender}\r\nOriginal-Message-ID: {about}\r\n"
        f"Disposition: manual-action/MDN-sent-manually; {disposition}\r\n\r\n--b--\r\n"
    )


def back(mailbox: Mailbox, ref: str) -> Any:
    """Each receipt that came back: its address, whether it was asked and whether opened."""
    found = mailbox.client.get(f"{MAIL}/messages/{ref}").json()["receipts_back"]
    return found and [(each["address"], each["asked"], each["opened"]) for each in found]


def test_a_message_shows_the_receipts_that_came_back_though_their_mail_is_gone(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    mailbox.seed(contract(), "Sent")
    [sent] = mailbox.refs("Sent")
    assert back(mailbox, sent) == []
    synced(db_session, mailboxes, user, 1)

    mailbox.seed(receipt("bo@example.org", "deleted"))
    mailbox.seed(receipt("Ana@example.org"))
    mailbox.seed(receipt("ana@example.org", "deleted"))
    mailbox.seed(receipt("stranger@example.net"))
    mailbox.seed(receipt("ana@example.org", about="<other@example.org>"))
    synced(db_session, mailboxes, user, 1)
    expected = {
        ("ana@example.org", True, True),
        ("bo@example.org", True, False),
        ("stranger@example.net", False, True),
    }
    assert set(back(mailbox, sent)) == expected

    mailbox.organize("trash", refs=mailbox.refs())
    synced(db_session, mailboxes, user, 1)
    assert set(back(mailbox, sent)) == expected

    assert mailbox.client.delete("/api/v1/accounts/1").status_code == 204
    assert db_session.scalars(select(ReceiptReturned)).all() == []


def test_only_the_users_own_message_that_asked_shows_receipts(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    mailbox.seed(contract(asks=False), "Sent")
    mailbox.seed(contract().replace(f"From: {ME}", "From: ana@example.org"))
    [unasked], [theirs] = mailbox.refs("Sent"), mailbox.refs()
    mailbox.seed(receipt("ana@example.org"))
    synced(db_session, mailboxes, user, 1)
    assert back(mailbox, unasked) is None
    assert back(mailbox, theirs) is None


def test_a_receipt_in_junk_or_of_another_account_is_not_shown(
    mailbox: Mailbox, db_session: Session, user: User, mailboxes: Mailboxes
) -> None:
    mailbox.seed(contract(), "Sent")
    [sent] = mailbox.refs("Sent")
    mailbox.seed(receipt("ana@example.org"), "Junk")
    synced(db_session, mailboxes, user, 1, "Junk")
    assert back(mailbox, sent) == []
    mailbox.seed(receipt("ana@example.org"))
    synced(db_session, mailboxes, user, 1)
    assert back(mailbox, sent) == [("ana@example.org", True, True)]
    db_session.execute(update(ReceiptReturned).values(account_id=2))
    assert back(mailbox, sent) == []


def test_receipts_that_cannot_be_written_cost_the_index_nothing(
    mailbox: Mailbox,
    db_session: Session,
    user: User,
    mailboxes: Mailboxes,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def failing(*_args: object) -> None:
        raise RuntimeError

    monkeypatch.setattr(returned_receipts, "record_returned", failing)
    mailbox.seed(receipt("ana@example.org"))
    synced(db_session, mailboxes, user, 1)
    assert len(db_session.scalars(select(MailIndexMessage)).all()) == 1
    assert db_session.scalars(select(ReceiptReturned)).all() == []


@pytest.mark.usefixtures("audited")
def test_an_answer_kept_before_what_it_was_says_only_that_there_is_one(
    mailbox: Mailbox, db_session: Session
) -> None:
    mailbox.seed(contract().replace(ME, "ana@example.org"))
    [ref] = mailbox.refs()
    assert mailbox.client.post(f"{MAIL}/messages/{ref}/receipt/decline").status_code == 200
    db_session.execute(update(ReceiptAnswered).values(sent=None))
    asked = mailbox.client.get(f"{MAIL}/messages/{ref}").json()["receipt"]
    assert asked["answer"] == "unknown"
    assert asked["answered_at"] is not None
