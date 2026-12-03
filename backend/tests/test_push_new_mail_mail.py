"""New mail pushed to the user's devices, on real mail in the Dovecot ``IMAP_TEST_HOST`` names
(``mise run test-backend-mail`` starts one); skipped without it: the index's sync records it, the
run its arrival woke moves it, and once the syncs that run queued are done it is pushed from
where it landed; a snoozed message brought back is pushed once more."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from mailroom.context import app_context
from mailroom.mail import service as mail_service
from mailroom.mail.notifications import set_folders
from mailroom.models import FilterRun, PushCandidate
from mailroom.push import new_mail
from mailroom.push.messages import payload_for
from mailroom.worker import tasks
from mailroom.worker.index import run_folder_sync
from mailroom.worker.runs import execute_run
from mailroom.worker.snoozes import wake_snooze
from mailroom_core.testing import mime
from tests.support.mail import mail_servers_ssl_context
from tests.test_api_accounts import added, new_account
from tests.test_api_filters import SHOP_SPEC
from tests.test_filter_runner import index_folder, set_run_filters, synced_folders
from tests.test_filters_dry_run import SHOP, Mailbox
from tests.test_mail_index_sync import jobs
from tests.test_push_sender import Browser, device
from tests.test_wake_on_actions import automatic
from tests.test_wake_on_sync import clear

if TYPE_CHECKING:
    from collections.abc import Callable

    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import AuditRecord, User
    from mailroom.worker.context import Mailboxes
    from mailroom_core.testing import ImapTestServer

pytestmark = pytest.mark.integration


@pytest.fixture
def mailbox(imap_server: ImapTestServer) -> Mailbox:
    return Mailbox(imap_server, imap_server.unique_user("push"))


@pytest.fixture
def account(user_client: TestClient, mailbox: Mailbox) -> int:
    """The mailbox as one of the user's accounts; its id."""
    server = mailbox.server
    endpoint = {"host": server.host, "port": server.port, "tls": "implicit"}
    body = new_account(login=mailbox.login, password=server.password, imap=endpoint)
    return added(user_client, body)


def synced(db: Session, mailboxes: Mailboxes, user: User, account: int, *folder_ids: int) -> None:
    for folder_id in folder_ids:
        while run_folder_sync(db, mailboxes, user.id, account, folder_id):
            pass


def pushed(db: Session) -> list[dict[str, object]]:
    return [job["push"] for job in jobs(db, tasks.SEND_PUSH)]


def test_mail_a_run_moves_into_a_chosen_folder_is_pushed_from_there_once(
    user_client: TestClient,
    db_session: Session,
    user: User,
    mailbox: Mailbox,
    account: int,
    mailboxes: Mailboxes,
) -> None:
    device(db_session, user, Browser())
    mailbox.append("Archive")
    set_run_filters(user_client, account, on=True)
    set_folders(db_session, user.id, account, ["INBOX", "Archive"])
    inbox = index_folder(db_session, user, account, "INBOX")
    archive = index_folder(db_session, user, account, "Archive")
    synced(db_session, mailboxes, user, account, inbox, archive)  # the first passes
    automatic(user_client, account, SHOP_SPEC)
    clear(db_session)
    mailbox.append_raw("INBOX", mime("Autumn sale", sender=SHOP, message_id="<sale@x>").encode())
    mailbox.append_raw("INBOX", mime("Lunch?", message_id="<lunch@x>").encode())

    synced(db_session, mailboxes, user, account, inbox)
    [run_id] = db_session.scalars(select(FilterRun.id).where(FilterRun.finished_at.is_(None)))
    assert [each.awaited for each in db_session.scalars(select(PushCandidate))] == [[run_id]] * 2
    execute_run(db_session, run_id, mailboxes)
    assert mailbox.subjects("Archive") == ["Autumn sale"]
    # As the worker does: the syncs the run queued, then the settling queued behind them.
    assert synced_folders(db_session) == {inbox, archive}
    assert jobs(db_session, tasks.SETTLE_NEW_MAIL) == [{"user_id": user.id, "account_id": account}]
    synced(db_session, mailboxes, user, account, inbox, archive)
    new_mail.settle(db_session, user.id, account, new_mail.imap_fetch(mailboxes, user.id))

    payloads = [payload_for(db_session, user.id, push) for push in pushed(db_session)]
    assert sorted((p.data["folder"], p.title, p.body) for p in payloads if p is not None) == [
        ("Archive", "Shop", "Autumn sale"),
        ("INBOX", "Maria Rossi", "Lunch?"),
    ]
    assert (
        len(db_session.scalars(select(PushCandidate)).all()) == 2
    )  # Archive's arrival: no new one


def test_a_snoozed_message_brought_back_is_pushed_once_more(
    user_client: TestClient,
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    mailbox: Mailbox,
    account: int,
    mailboxes: Mailboxes,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    audited: Callable[[int], list[AuditRecord]],
) -> None:
    _ = audited
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    device(db_session, user, Browser())
    inbox = index_folder(db_session, user, account, "INBOX")
    synced(db_session, mailboxes, user, account, inbox)
    mailbox.append_raw("INBOX", mime("Plans", message_id="<plans@x>").encode())
    synced(db_session, mailboxes, user, account, inbox)
    new_mail.settle(db_session, user.id, account, new_mail.imap_fetch(mailboxes, user.id))
    [first] = pushed(db_session)

    listed = user_client.get(
        f"/api/v1/mail/accounts/{account}/messages", params={"folder": "INBOX"}
    ).json()["messages"]
    ctx = app_context(application.state)
    assert ctx is not None
    until = datetime.now(UTC) + timedelta(hours=1)
    snoozed = mail_service.snooze(ctx, user.id, listed[0]["ref"], until)
    assert wake_snooze(sessions, mailboxes, int(snoozed.snooze_id)) == "ok"
    synced(db_session, mailboxes, user, account, inbox)  # finds it back: the ledger's, no new mail
    new_mail.settle(db_session, user.id, account, new_mail.imap_fetch(mailboxes, user.id))
    new_mail.settle(db_session, user.id, account, new_mail.imap_fetch(mailboxes, user.id))

    again = [push for push in pushed(db_session) if push != first]
    assert len(again) == 1
    payload = payload_for(db_session, user.id, again[0])
    assert payload is not None
    assert (payload.title, payload.body) == ("Maria Rossi", "Plans")
