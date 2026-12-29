"""The drafts that answer a message (``docs/requirements/mail-client.md``, *Drafts that answer a
message*), over the index's rows, and with a reply saved to the test Dovecot and synced."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest

from mailroom.auth.users import create_user
from mailroom.mail.index.answering import MAX_ANSWERING, answering_drafts
from mailroom.models import ScheduledSend
from mailroom.reach import Reach
from mailroom_core.mail import MessageRef, format_ref
from mailroom_core.testing import mime, raw_client, seed
from tests.conftest import PASSWORD
from tests.support.mail import mail_servers_ssl_context
from tests.test_api_accounts import added, new_account
from tests.test_api_compose import ME
from tests.test_mail_index_reads import ALL_MAIL, ready
from tests.test_mail_index_rows import message
from tests.test_mail_index_sync import synced

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session
    from starlette.testclient import TestClient

    from mailroom.models import MailIndexMessage, User
    from mailroom.worker.context import Mailboxes
    from mailroom_core.testing import ImapTestServer

URL = "/api/v1/mail/drafts/answering"
DAY = datetime(2026, 12, 20, tzinfo=UTC)
PLAN = "<plan@example.org>"


def draft(folder: int, user: User, uid: int, **changes: Any) -> MailIndexMessage:
    fields = {
        "in_reply_to": PLAN,
        "message_id": f"<draft-{folder}-{uid}@example.org>",
        "received": DAY + timedelta(hours=uid),
        "snippet": f"Draft {uid}",
    }
    return message(folder, user.id, uid, **(fields | changes))


def found(db: Session, user: User, *ids: str, reach: Reach | None = None) -> list[tuple[int, str]]:
    drafts = answering_drafts(db, user.id, reach or Reach(), ids or (PLAN,))
    return [(each.account, each.preview) for each in drafts]


def test_the_drafts_answering_a_message_come_from_drafts_last_saved_first(
    db_session: Session, user: User
) -> None:
    drafts = ready(db_session, user, 1, "Entwürfe", role="drafts")
    elsewhere = ready(db_session, user, 2, "Drafts", role="drafts")
    inbox = ready(db_session, user, 1, "INBOX", role="inbox")
    db_session.add_all(
        [
            draft(drafts, user, 1),
            draft(drafts, user, 2, in_reply_to="<lunch@example.org>"),
            draft(drafts, user, 3, in_reply_to=None),
            draft(drafts, user, 4),
            # A reply of the same message begun from another account.
            draft(elsewhere, user, 2, snippet="From home"),
            # A reply received is no draft.
            draft(inbox, user, 5),
        ]
    )
    db_session.commit()

    assert found(db_session, user) == [(1, "Draft 4"), (2, "From home"), (1, "Draft 1")]
    both = found(db_session, user, PLAN, "<lunch@example.org>")
    assert sorted(both) == [(1, "Draft 1"), (1, "Draft 2"), (1, "Draft 4"), (2, "From home")]
    assert found(db_session, user, "<other@example.org>") == []
    assert found(db_session, user, reach=Reach(accounts=frozenset({2}))) == [(2, "From home")]
    first, *_ = answering_drafts(db_session, user.id, Reach(), [PLAN])
    assert first.ref == format_ref(MessageRef(1, "Entwürfe", 7, 4))


def test_gmails_drafts_are_all_mails_with_the_label(db_session: Session, user: User) -> None:
    all_mail = ready(db_session, user, 1, ALL_MAIL, role="all")
    unnamed = ready(db_session, user, 2, ALL_MAIL)
    trash = ready(db_session, user, 1, "[Gmail]/Trash", role="trash")
    db_session.add_all(
        [
            draft(all_mail, user, 1, labels=["\\Draft"]),
            draft(all_mail, user, 2, labels=["\\Sent"]),
            draft(unnamed, user, 3, labels=["\\Draft", "Work"]),
            draft(trash, user, 4, labels=["\\Draft"]),
        ]
    )
    db_session.commit()

    assert found(db_session, user) == [(2, "Draft 3"), (1, "Draft 1")]


def test_a_draft_counts_once_whatever_versions_are_there(db_session: Session, user: User) -> None:
    drafts = ready(db_session, user, 1, "Drafts", role="drafts")
    same = {"message_id": "<one@example.org>"}
    db_session.add_all([draft(drafts, user, 1, **same), draft(drafts, user, 2, **same)])
    db_session.add_all(draft(drafts, user, uid, message_id=None) for uid in (3, 4))
    db_session.commit()

    assert found(db_session, user) == [(1, "Draft 4"), (1, "Draft 3"), (1, "Draft 2")]

    db_session.add_all(draft(drafts, user, uid) for uid in range(5, 6 + MAX_ANSWERING))
    db_session.commit()
    assert len(found(db_session, user)) == MAX_ANSWERING


def test_a_folder_off_the_index_or_anothers_draft_shows_nothing(
    db_session: Session, user: User
) -> None:
    off = ready(db_session, user, 1, "Drafts", role="drafts", enabled=False)
    building = ready(db_session, user, 2, "Drafts", role="drafts", state="syncing")
    other = create_user(db_session, "someone-else", PASSWORD)
    theirs = ready(db_session, other, 3, "Drafts", role="drafts")
    db_session.add_all([draft(off, user, 1), draft(building, user, 1), draft(theirs, other, 1)])
    db_session.commit()

    assert found(db_session, user) == []


def test_the_route_says_what_is_scheduled_and_asks_no_server(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    # No such accounts: a mailbox asked would fail.
    drafts = ready(db_session, user, 1, "Drafts", role="drafts")
    db_session.add_all([draft(drafts, user, 1), draft(drafts, user, 2)])
    db_session.add(
        ScheduledSend(
            user_id=user.id,
            account_id=1,
            ref="r",
            send_key="k",
            subject="s",
            recipients=[],
            via="web",
            message_id=f"<draft-{drafts}-2@example.org>",
            send_at=DAY + timedelta(days=1),
            state="held",
        )
    )
    db_session.commit()

    answer = user_client.post(URL, json={"message_ids": [PLAN, "<none@example.org>"]})

    assert answer.status_code == 200, answer.text
    assert answer.headers["cache-control"] == "private, no-store"
    held, plain = answer.json()["drafts"]
    assert held == {
        "ref": format_ref(MessageRef(1, "Drafts", 7, 2)),
        "account_id": 1,
        "answers": PLAN,
        "message_id": f"<draft-{drafts}-2@example.org>",
        "saved_at": "2026-12-20T02:00:00Z",
        "preview": "Draft 2",
        "scheduled": {"send_at": "2026-12-21T00:00:00Z", "failed": False},
    }
    assert plain["scheduled"] is None
    assert user_client.post(URL, json={"message_ids": ["<none@example.org>"]}).json() == {
        "drafts": []
    }


@pytest.mark.parametrize("ids", [[], [""], ["x" * 901], [PLAN] * 51])
def test_the_route_bounds_what_is_asked(user_client: TestClient, ids: list[str]) -> None:
    assert user_client.post(URL, json={"message_ids": ids}).status_code == 422


def test_a_reply_saved_shows_on_the_message_it_answers_until_it_is_deleted(
    user_client: TestClient,
    db_session: Session,
    mailboxes: Mailboxes,
    imap_server: ImapTestServer,
    user: User,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(application.state, "mail_ssl_context", mail_servers_ssl_context())
    login = imap_server.unique_user("answering")
    endpoint = {"host": imap_server.host, "port": imap_server.port, "tls": "implicit"}
    account = added(
        user_client, new_account(login=login, password=imap_server.password, imap=endpoint)
    )
    uid = seed(imap_server, login, "INBOX", mime("Plan", sender="ada@example.org", to=ME))
    with raw_client(imap_server, login) as raw:
        validity = raw.select_folder("INBOX", readonly=True)[b"UIDVALIDITY"]
    answered = format_ref(MessageRef(account, "INBOX", validity, uid))
    message_id = user_client.get(f"/api/v1/mail/messages/{answered}").json()["message_id"]

    def saved(ref: str | None, text: str, compose_id: str) -> Any:
        fields = {
            "account": account,
            "compose_id": compose_id,
            "ref": ref,
            "answers": answered,
            "to": [{"name": "", "address": "ada@example.org"}],
            "subject": "Re: Plan",
            "text": text,
        }
        answer = user_client.post(
            "/api/v1/mail/drafts", files=[("draft", (None, json.dumps(fields)))]
        )
        assert answer.status_code == 201, answer.text
        return answer.json()["ref"]

    def shown() -> list[tuple[str, str]]:
        synced(db_session, mailboxes, user, account, "Drafts")
        answer = user_client.post(URL, json={"message_ids": [message_id]})
        return [(each["ref"], each["preview"]) for each in answer.json()["drafts"]]

    compose_id = str(uuid.uuid4())
    assert shown() == []
    first = saved(None, "Half", compose_id)
    assert shown() == [(first, "Half")]
    second = saved(first, "Half written", compose_id)
    assert shown() == [(second, "Half written")]
    assert user_client.delete(f"/api/v1/mail/drafts/{second}").status_code == 200
    assert shown() == []
