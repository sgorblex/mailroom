"""The tags tools over ``/mcp`` (``docs/requirements/tags.md``): ``tags_list`` giving the user's
tags, ``messages_tag`` putting them on and off by name, and the tags each message holds named in
the lines and in ``message_read``, found by ``tag:``. The mail cases run against the Dovecot
``IMAP_TEST_HOST`` names (skipped without it), which keeps keywords."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from mailroom.mail import connections, tags
from mailroom.models import AuditRecord, Tag
from mailroom.oauth.config import ACCOUNT_IDS_CLAIM
from mailroom_core.mail import MESSAGES
from mailroom_core.testing import mime
from tests.test_mcp import MailAccounts, Mcp, inbox_ref, refs_in, stored
from tests.test_mcp import _mcp_application as _mcp_application  # the fixtures
from tests.test_mcp import ctx as ctx
from tests.test_mcp import mail as mail
from tests.test_mcp import mcp as mcp
from tests.test_mcp import token as token

if TYPE_CHECKING:
    from sqlalchemy.engine import Connection
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.models import User
    from mailroom_core.mail import Tag as CoreTag

pytestmark = pytest.mark.usefixtures("numbered_accounts")


@pytest.fixture(autouse=True)
def _tags_in_the_test(sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch) -> None:
    """The user's tags as the connections look them up, on a connection, but the
    test's own: the tags are in its transaction."""

    def core_tags(_connection: Connection, user_id: int) -> list[CoreTag]:
        with sessions() as db:
            return tags.core_tags(db.connection(), user_id)

    monkeypatch.setattr(connections, "core_tags", core_tags)


@pytest.fixture
def work(db_session: Session, user: User) -> Tag:
    made = tags.create(db_session, user.id, "Work", "blue")
    db_session.commit()
    return made


def test_tags_list_gives_each_tag_s_name_colour_and_keyword(
    mcp: Mcp, token: str, db_session: Session, user: User, work: Tag
) -> None:
    trip = tags.create(db_session, user.id, "Next trip", "teal")
    db_session.commit()
    assert mcp.call(token, "tags_list") == {
        "tags": [
            {"name": "Work", "colour": "blue", "keyword": work.keyword},
            {"name": "Next trip", "colour": "teal", "keyword": trip.keyword},
        ]
    }


def test_an_agent_tags_and_untags_messages_by_name(
    mcp: Mcp, token: str, mail: MailAccounts, db_session: Session, user: User, work: Tag
) -> None:
    login = mail.add()
    mail.seed(login, mime("plans"))
    ref = inbox_ref(mcp, token)
    assert "tags:" not in mcp.text(token, "messages_list", folder="INBOX")

    tagged = mcp.text(token, "messages_tag", refs=[ref], add=["work"])
    assert f"{ref} unread, tags: Work" in tagged
    assert work.keyword in stored(mail, login, "INBOX")[0][1]
    assert "tags: Work" in mcp.text(token, "messages_list", folder="INBOX")
    assert "Tags: Work" in mcp.text(token, "message_read", ref=ref)
    assert refs_in(mcp.text(token, "messages_search", query="tag:work")) == [ref]

    untagged = mcp.text(token, "messages_tag", refs=[ref], remove=["Work"])
    assert f"{ref} unread, tags: none" in untagged
    assert stored(mail, login, "INBOX")[0][1] == ()
    records = db_session.scalars(
        select(AuditRecord).where(AuditRecord.user_id == user.id).order_by(AuditRecord.id)
    ).all()
    assert [(r.actor, r.action, r.result) for r in records] == [
        ("agent", "tag", "ok"),
        ("agent", "tag", "ok"),
    ]


def test_an_agent_makes_a_tag_once(
    mcp: Mcp,
    token: str,
    db_session: Session,
    user: User,
    work: Tag,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = mcp.call(token, "tag_create", name=" Next trip ", colour="teal")
    assert made == {
        "name": "Next trip",
        "colour": "teal",
        "keyword": "next_trip",
        "created": True,
    }
    again = mcp.call(token, "tag_create", name="next TRIP")
    assert again == {**made, "created": False}
    assert mcp.call(token, "tag_create", name="Home")["colour"] == "gray"
    assert [tag.name for tag in tags.tags_of(db_session, user.id)] == ["Work", "Next trip", "Home"]
    for name in ("a/b", " ", "Starred"):
        assert mcp.error(token, "tag_create", name=name)
    assert "Invalid arguments" in mcp.error(token, "tag_create", name="x", colour="red")

    monkeypatch.setattr(tags, "MAX_USER_TAGS", 3)
    assert "3 tags already" in mcp.error(token, "tag_create", name="More")
    assert mcp.call(token, "tag_create", name=work.name)["created"] is False


@pytest.mark.usefixtures("work")
def test_a_tag_no_one_made_is_refused(mcp: Mcp, token: str, mail: MailAccounts) -> None:
    login = mail.add()
    mail.seed(login, mime("plans"))
    ref = inbox_ref(mcp, token)
    assert mcp.error(token, "messages_tag", refs=[ref], add=["Home"]) == 'No tag is named "Home".'
    assert mcp.error(token, "messages_search", query="tag:Home") == 'No tag is named "Home".'
    assert "Give a tag to add or remove." in mcp.error(token, "messages_tag", refs=[ref])
    twice = mcp.error(token, "messages_tag", refs=[ref], add=["Work"], remove=["work"])
    assert "Each tag is added or removed once." in twice


@pytest.mark.usefixtures("work")
def test_a_message_of_an_account_beyond_is_not_there(
    mcp: Mcp, user: User, mail: MailAccounts
) -> None:
    mail.add("work")
    home = mail.add("home")
    mail.seed(home, mime("private"))
    token = mcp.verifier.issue(user.id)
    [ref] = refs_in(mcp.text(token, "messages_list", account_id=2, folder="INBOX"))
    narrowed = mcp.verifier.tokens[token]
    narrowed.claims = {**(narrowed.claims or {}), ACCOUNT_IDS_CLAIM: [1]}
    assert mcp.error(token, "messages_tag", refs=[ref], add=["Work"]) == MESSAGES["not_found"]
    assert stored(mail, home, "INBOX")[0][1] == ()
