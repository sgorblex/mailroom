# ruff: noqa: F811 - the fixtures imported from test_push_new_mail
"""Pushed new mail whose notification is closed once it no longer matters
(``mailroom.push.cleared``): read, moved, deleted or Handled since, as the index has it."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import delete, select, update

from mailroom.accounts.handled import store_handled_mark
from mailroom.mail.index.writes import notify
from mailroom.models import MailIndexMessage, PushCandidate
from mailroom.push import cleared, new_mail
from mailroom.push.messages import payload_for
from mailroom.push.new_mail import KEPT
from mailroom.push.payload import encoded, for_device
from mailroom.worker import tasks
from mailroom_core.mail import MessageRef, format_ref, parse_handled
from tests.test_mail_index_rows import message
from tests.test_mail_index_sync import jobs
from tests.test_mail_index_writes import VALIDITY
from tests.test_mail_index_writes import folder as index_folder
from tests.test_push_new_mail import (  # noqa: F401 - fixtures
    Server,
    account,
    drop_jobs,
    indexed,
    phone,
    pushes,
    server,
    settle,
    sync,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.models import User
    from tests.test_push_sender import Browser

pytestmark = pytest.mark.integration

ALL_MAIL = "[Gmail]/All Mail"


def ref(account: int, path: str, uid: int, validity: int = VALIDITY) -> str:
    return format_ref(MessageRef(account, path, validity, uid))


def tag(text_ref: str) -> str:
    return f"mailroom:{text_ref}"


def pushed(db: Session, user: User, account: int, text_ref: str, folder: str = "INBOX") -> int:
    """A candidate pushed one by one as ``text_ref`` from ``folder``."""
    row = PushCandidate(
        user_id=user.id,
        account_id=account,
        folder=folder,
        uid_validity=VALIDITY,
        uid=1,
        state="done",
        pushed_ref=text_ref,
        pushed_folder=folder,
    )
    db.add(row)
    db.commit()
    return row.id


def clears(db: Session) -> list[dict[str, Any]]:
    return [push for push in pushes(db) if push["kind"] == "clear"]


def cleared_at(db: Session, candidate: int) -> datetime | None:
    db.expire_all()
    return db.scalar(select(PushCandidate.cleared_at).where(PushCandidate.id == candidate))


def test_a_pushed_message_read_since_is_cleared_once(
    db_session: Session, user: User, account: int, server: Server, phone: Browser
) -> None:
    """The whole way: settling keeps the ref it pushed; the index's change queues the check;
    the check pushes the tag to close, once."""
    inbox = indexed(db_session, user, account)
    server.arrive(1)
    sync(db_session, server, user, account, inbox)
    settle(db_session, user, account)
    [candidate] = db_session.scalars(select(PushCandidate)).all()
    text_ref = ref(account, "INBOX", 1)
    assert (candidate.pushed_ref, candidate.pushed_folder) == (text_ref, "INBOX")
    # Settling queued a check too, for a change made while it read the index.
    assert jobs(db_session, tasks.CLEAR_PUSHED) == [{"user_id": user.id, "account_id": account}]

    drop_jobs(db_session, tasks.CLEAR_PUSHED)
    # Nothing changed for it: checked, nothing cleared.
    notify(db_session, user.id, account, inbox)
    db_session.commit()
    assert jobs(db_session, tasks.CLEAR_PUSHED) == [{"user_id": user.id, "account_id": account}]
    assert cleared.clear(db_session, user.id, account) == 0

    db_session.execute(update(MailIndexMessage).values(flags=["\\Seen"]))
    notify(db_session, user.id, account, inbox)
    notify(db_session, user.id, account, inbox)
    db_session.commit()
    assert len(jobs(db_session, tasks.CLEAR_PUSHED)) == 1  # one waiting is enough
    assert cleared.clear(db_session, user.id, account) == 1
    assert clears(db_session) == [{"kind": "clear", "tags": [tag(text_ref)]}]
    assert cleared_at(db_session, candidate.id) is not None
    # Cleared once: no more checks for the account.
    drop_jobs(db_session, tasks.CLEAR_PUSHED)
    notify(db_session, user.id, account, inbox)
    db_session.commit()
    assert jobs(db_session, tasks.CLEAR_PUSHED) == []
    assert cleared.clear(db_session, user.id, account) == 0


def test_moved_deleted_or_a_folder_made_anew_is_cleared(
    db_session: Session, user: User, account: int
) -> None:
    inbox = index_folder(db_session, user, account, "INBOX", (1, 2))
    index_folder(db_session, user, account, "Renewed", (1,), uid_validity=VALIDITY + 1)
    kept = pushed(db_session, user, account, ref(account, "INBOX", 1))
    moved = pushed(db_session, user, account, ref(account, "INBOX", 2))
    renewed = pushed(db_session, user, account, ref(account, "Renewed", 1), "Renewed")
    off = pushed(db_session, user, account, ref(account, "Off the index", 1), "Off the index")
    db_session.execute(
        delete(MailIndexMessage).where(
            MailIndexMessage.folder_id == inbox, MailIndexMessage.uid == 2
        )
    )
    db_session.commit()
    assert cleared.clear(db_session, user.id, account) == 2
    assert [cleared_at(db_session, each) is not None for each in (kept, moved, renewed, off)] == [
        False,
        True,
        True,
        False,
    ]
    [push] = clears(db_session)
    assert sorted(push["tags"]) == sorted(
        [tag(ref(account, "INBOX", 2)), tag(ref(account, "Renewed", 1))]
    )


@pytest.mark.parametrize(
    ("mark", "changes"),
    [
        (None, {"flags": ["\\Flagged"]}),
        ("keyword:$Done", {"keywords": ["$done"]}),
        ("label:Done", {"labels": ["Done"]}),
    ],
)
def test_handled_as_the_account_keeps_the_mark_is_cleared(
    db_session: Session, user: User, account: int, mark: str | None, changes: dict[str, Any]
) -> None:
    index_folder(db_session, user, account, "INBOX", (1,))
    if mark is not None:
        # Over the row a new account gets, following the user's list.
        store_handled_mark(db_session, user.id, account, parse_handled(mark))
    candidate = pushed(db_session, user, account, ref(account, "INBOX", 1))
    # Another mark than the account's: still shown.
    db_session.execute(update(MailIndexMessage).values(keywords=["$Other"]))
    db_session.commit()
    assert cleared.clear(db_session, user.id, account) == 0
    db_session.execute(update(MailIndexMessage).values(**changes))
    db_session.commit()
    assert cleared.clear(db_session, user.id, account) == 1
    assert cleared_at(db_session, candidate) is not None
    # A push of it still to go (a retry, say) shows nothing.
    push = {"kind": "new_mail", "ref": ref(account, "INBOX", 1), "folder": "INBOX"}
    assert new_mail.payload_of(db_session, user.id, push) is None


def test_on_gmail_a_message_that_lost_the_folder_s_label_is_cleared(
    db_session: Session, user: User, account: int
) -> None:
    all_mail = index_folder(db_session, user, account, ALL_MAIL)
    db_session.add_all(
        message(all_mail, user.id, uid, gm_msgid=uid, labels=["\\Inbox", "Work"]) for uid in (1, 2)
    )
    db_session.commit()
    inbox = pushed(db_session, user, account, ref(account, ALL_MAIL, 1), "INBOX")
    work = pushed(db_session, user, account, ref(account, ALL_MAIL, 2), "Work")
    assert cleared.clear(db_session, user.id, account) == 0
    # Archived: out of INBOX, still in Work.
    db_session.execute(update(MailIndexMessage).values(labels=["Work"]))
    db_session.commit()
    assert cleared.clear(db_session, user.id, account) == 1
    assert (cleared_at(db_session, inbox) is not None, cleared_at(db_session, work)) == (True, None)


def test_a_candidate_kept_past_a_day_is_left_alone(
    db_session: Session, user: User, account: int
) -> None:
    index_folder(db_session, user, account, "INBOX")
    candidate = pushed(db_session, user, account, ref(account, "INBOX", 1))
    later = datetime.now(UTC) + KEPT + timedelta(minutes=1)
    assert cleared.clear(db_session, user.id, account, now=later) == 0
    assert cleared_at(db_session, candidate) is None


def test_many_cleared_go_in_pushes_of_forty_tags(
    db_session: Session, user: User, account: int
) -> None:
    index_folder(db_session, user, account, "INBOX")
    for uid in range(1, 46):
        pushed(db_session, user, account, ref(account, "INBOX", uid))
    assert cleared.clear(db_session, user.id, account) == 45
    assert [len(push["tags"]) for push in clears(db_session)] == [40, 5]


def test_the_clear_payload_names_the_tags_for_every_device(db_session: Session, user: User) -> None:
    payload = payload_for(db_session, user.id, {"kind": "clear", "tags": ["mailroom:1:INBOX:7:1"]})
    assert payload is not None
    assert (payload.kind, payload.data) == ("clear", {"tags": ["mailroom:1:INBOX:7:1"]})
    # A device that hides content closes its notifications all the same.
    assert for_device(payload, hide_content=True) == payload
    assert b"mailroom:1:INBOX:7:1" in encoded(payload)
    with pytest.raises(ValueError, match="not a clear push"):
        payload_for(db_session, user.id, {"kind": "clear", "tags": "x"})
