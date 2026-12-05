"""The views tools over ``/mcp``: ``views_list`` and ``view_messages`` reading the built-in views
and the saved ones as the REST view routes do, from the mail index (a search of a view's folders
live where it must be). The mail cases run against the Dovecot ``IMAP_TEST_HOST`` names (skipped
without it)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import pytest

from mailroom.mail import saved_views
from mailroom.oauth.config import ACCOUNT_IDS_CLAIM
from mailroom_core.testing import mime
from tests.test_mail_index_reads import ready
from tests.test_mail_index_rows import message
from tests.test_mcp import ENVELOPE, MailAccounts, Mcp, refs_in
from tests.test_mcp import _mcp_application as _mcp_application  # the fixtures
from tests.test_mcp import ctx as ctx
from tests.test_mcp import mail as mail
from tests.test_mcp import mcp as mcp
from tests.test_mcp import token as token

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.models import User

pytestmark = pytest.mark.usefixtures("numbered_accounts")

DAY = datetime(2026, 11, 20, 9, tzinfo=UTC)


def _two_inboxes(mail: MailAccounts, db_session: Session, user: User) -> None:
    """Accounts 1 and 2, their INBOXes indexed: "first" in 1, "second" (unread) in 2, and an
    "archived" message in account 2's Archive."""
    mail.add("work")
    mail.add("home")
    work = ready(db_session, user, 1, "INBOX")
    home = ready(db_session, user, 2, "INBOX")
    archive = ready(db_session, user, 2, "Archive")
    db_session.add_all(
        [
            message(work, user.id, 1, received=DAY, subject="first", flags=["\\Seen"]),
            message(home, user.id, 1, received=DAY + timedelta(hours=1), subject="second"),
            message(archive, user.id, 1, received=DAY + timedelta(hours=2), subject="archived"),
        ]
    )
    db_session.commit()


def _subjects(text: str) -> list[str]:
    return [
        word
        for line in text.splitlines()
        for word in ("first", "second", "archived")
        if word in line
    ]


def test_views_list_gives_the_built_in_views_and_the_saved_ones(
    mcp: Mcp, token: str, mail: MailAccounts, db_session: Session, user: User
) -> None:
    mail.add()
    saved = saved_views.create_view(
        db_session, user.id, [1], "Filed", sources=[(1, "Archive")], query="is:unread"
    )
    views = mcp.call(token, "views_list")["views"]
    assert [view["view"] for view in views] == [
        "all_inboxes",
        "all_sent",
        "all_drafts",
        "all_archive",
        "all_junk",
        "all_trash",
        saved.id,
    ]
    assert views[0] == {
        "view": "all_inboxes",
        "name": "All inboxes",
        "reads": "INBOX of every account",
    }
    assert views[-1] == {
        "view": saved.id,
        "name": "Filed",
        "folders": [{"account_id": 1, "folder": "Archive"}],
        "query": "is:unread",
        "subfolders": False,
    }


def test_all_inboxes_merges_every_account(
    mcp: Mcp, token: str, mail: MailAccounts, db_session: Session, user: User
) -> None:
    _two_inboxes(mail, db_session, user)
    text = mcp.text(token, "view_messages", view="all_inboxes")
    assert _subjects(text) == ["second", "first"]
    assert ENVELOPE.search(text)
    assert len(refs_in(text)) == 2
    assert "Each line: ref · folder · date" in text
    assert "Dates are in" in text
    unread = mcp.text(token, "view_messages", view="all_inboxes", query="is:unread")
    assert _subjects(unread) == ["second"]


def test_a_saved_view_is_read_by_its_id(
    mcp: Mcp, token: str, mail: MailAccounts, db_session: Session, user: User
) -> None:
    _two_inboxes(mail, db_session, user)
    view = saved_views.create_view(
        db_session, user.id, [1, 2], "Mixed", sources=[(1, "INBOX"), (2, "Archive")]
    )
    assert _subjects(mcp.text(token, "view_messages", view=view.id)) == ["archived", "first"]
    # As the id reads in the list's text, too.
    assert _subjects(mcp.text(token, "view_messages", view=str(view.id))) == ["archived", "first"]
    search = saved_views.create_view(db_session, user.id, [1, 2], "Unread", query="is:unread")
    assert _subjects(mcp.text(token, "view_messages", view=search.id)) == ["second"]


def test_a_text_search_of_a_view_asks_the_servers(mcp: Mcp, token: str, mail: MailAccounts) -> None:
    work = mail.add("work")
    home = mail.add("home")
    mail.seed(work, mime("Lunch", text="the pistachio cake"))
    mail.seed(home, mime("Dinner", text="a pistachio gelato"))
    mail.seed(home, mime("Other", text="nothing here"))
    text = mcp.text(token, "view_messages", view="all_inboxes", query="pistachio")
    assert "Lunch" in text
    assert "Dinner" in text
    assert "Other" not in text


def test_a_view_s_refusals(mcp: Mcp, token: str, mail: MailAccounts) -> None:
    mail.add()
    assert "in: or account:" in mcp.error(token, "view_messages", view="all_inboxes", query="in:x")
    assert "in: or account:" in mcp.error(
        token, "view_messages", view="all_inboxes", query="account:1"
    )
    assert "No such view." in mcp.error(token, "view_messages", view=999)
    assert "Only All inboxes" in mcp.error(token, "view_messages", view="all_sent", subfolders=True)
    assert "Invalid arguments" in mcp.error(token, "view_messages", view="inboxes")
    assert "(" in mcp.error(token, "view_messages", view="all_inboxes", query="from:")


def test_an_app_narrowed_to_one_account_sees_that_one_only(
    mcp: Mcp, mail: MailAccounts, db_session: Session, user: User
) -> None:
    _two_inboxes(mail, db_session, user)
    view = saved_views.create_view(
        db_session, user.id, [1, 2], "Mixed", sources=[(1, "INBOX"), (2, "Archive")]
    )
    token = mcp.verifier.issue(user.id)
    narrowed = mcp.verifier.tokens[token]
    narrowed.claims = {**(narrowed.claims or {}), ACCOUNT_IDS_CLAIM: [1]}
    [saved] = [v for v in mcp.call(token, "views_list")["views"] if v["view"] == view.id]
    assert saved["folders"] == [{"account_id": 1, "folder": "INBOX"}]
    assert _subjects(mcp.text(token, "view_messages", view="all_inboxes")) == ["first"]
    assert _subjects(mcp.text(token, "view_messages", view=view.id)) == ["first"]
