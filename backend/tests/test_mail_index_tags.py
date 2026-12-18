"""Tags on the mail index (``docs/requirements/tags.md``): a row holds a tag by its keyword, or
on Gmail by its label, any case; ``tag:`` reads them so, a deleted tag's name matching nothing;
and a tag change the app made is written to the rows as each account keeps it."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select

from mailroom.mail.index import reads, writes
from mailroom.mail.tags import tags_of
from mailroom.models import MailIndexMessage, Tag
from mailroom_core.config import TimeZoneName
from mailroom_core.mail import (
    AuditItem,
    MessageRef,
    Negated,
    SearchQuery,
    SearchTerm,
    Source,
    format_ref,
)
from tests.test_mail_index_reads import ready, unasked
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.models import User

UTC_ZONE = TimeZoneName("UTC")
GMAIL_ID = 1_700_000_000_000_000_000


def tag(db: Session, user: User, name: str, keyword: str, position: int = 0) -> Tag:
    row = Tag(
        user_id=user.id, name=name, colour="blue", keyword=keyword, label=name, position=position
    )
    db.add(row)
    db.commit()
    return row


def test_a_row_holds_a_tag_by_keyword_or_gmail_label_in_any_case(
    db_session: Session, user: User
) -> None:
    tag(db_session, user, "Work", "work")
    tag(db_session, user, "Città", "$MailroomTag-ab12cd34", position=1)
    inbox = ready(db_session, user, 1, "INBOX")
    every = ready(db_session, user, 2, "[Gmail]/All Mail")
    db_session.add_all(
        [
            message(inbox, user.id, 1, subject="kept", keywords=["WORK"]),
            message(inbox, user.id, 2, subject="generated", keywords=["$mailroomtag-AB12CD34"]),
            message(inbox, user.id, 3, subject="none", keywords=["other"]),
            message(
                every,
                user.id,
                1,
                subject="labelled",
                labels=["\\Inbox", "work"],
                gm_msgid=GMAIL_ID,
            ),
        ]
    )
    db_session.commit()
    sources = reads.index_sources(
        db_session,
        user.id,
        [Source(1, "INBOX"), Source(2, "[Gmail]/All Mail")],
        gmail=unasked,
        listing=unasked,
    )
    assert sources is not None

    def read(query: SearchQuery | None) -> dict[str, tuple[str, ...]]:
        found = reads.read_rows(db_session, user.id, sources, query, zone=UTC_ZONE, limit=10)
        return {summary.subject: summary.tags for summary, _ in found}

    assert read(None) == {
        "kept": ("work",),
        "generated": ("$MailroomTag-ab12cd34",),
        "none": (),
        "labelled": ("work",),
    }
    work = SearchTerm("tag", "WORK")
    assert set(read(SearchQuery(where=work))) == {"kept", "labelled"}
    assert set(read(SearchQuery(where=SearchTerm("tag", "città")))) == {"generated"}
    assert set(read(SearchQuery(where=Negated(work)))) == {"generated", "none"}
    assert read(SearchQuery(where=SearchTerm("tag", "Gone"))) == {}


def test_a_tag_change_is_written_as_each_account_keeps_it(
    db_session: Session, sessions: sessionmaker[Session], user: User
) -> None:
    tag(db_session, user, "Work", "work")
    inbox = ready(db_session, user, 1, "INBOX")
    every = ready(db_session, user, 2, "[Gmail]/All Mail")
    db_session.add_all(
        [
            message(inbox, user.id, 1, keywords=["other"]),
            message(every, user.id, 1, labels=["\\Inbox"], gm_msgid=GMAIL_ID),
        ]
    )
    db_session.commit()

    def change(account: int, path: str, **asked: tuple[str, ...]) -> tuple[list[str], list[str]]:
        item = AuditItem(account=account, folder=path, uid=1, result="ok", **asked)
        ref = format_ref(MessageRef(account, path, 7, 1))
        writes.organized(sessions, user.id, [item], [], refs=[ref])
        row = db_session.scalars(
            select(MailIndexMessage).where(
                MailIndexMessage.folder_id == (inbox if account == 1 else every)
            )
        ).one()
        db_session.refresh(row)
        return sorted(row.keywords), sorted(row.labels or ())

    assert change(1, "INBOX", tags_added=("work",)) == (["other", "work"], [])
    assert change(1, "INBOX", tags_removed=("WORK",)) == (["other"], [])
    assert change(2, "[Gmail]/All Mail", tags_added=("work",)) == ([], ["Work", "\\Inbox"])
    assert change(2, "[Gmail]/All Mail", tags_removed=("work",)) == ([], ["\\Inbox"])
    assert [row.name for row in tags_of(db_session, user.id)] == ["Work"]
