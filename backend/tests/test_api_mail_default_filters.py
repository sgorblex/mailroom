"""Default filters (``docs/requirements/mail-client.md``, *Default filters*): set, read and
cleared for a folder or a saved view, each the user's own, checked as a search line without a
scope; applied to a list, a search started there and a count when asked, never to a search of
every account; how many messages one hides, from the index (by conversation too) or live; and
following a folder renamed or deleted, an account removed and a view deleted."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select

from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.mail import default_filters, filter_lines
from mailroom.models import DefaultFilter, MailIndexMessage
from mailroom_core.mail import AllOf, Negated, SearchQuery, SearchTerm
from mailroom_core.testing import create_folders, folder_contents, mime
from tests.test_api_accounts import added, new_account
from tests.test_api_mail import MAIL, Mailbox, folder_call
from tests.test_api_mail import mailbox as mailbox  # the fixture
from tests.test_mail_index_reads import ready
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User

FILTERS = f"{MAIL}/default-filters"
DAY = datetime(2026, 11, 20, tzinfo=UTC)
HANDLED = "\\Flagged"
"""Handled as an account keeps it by default: starred."""


@pytest.fixture(autouse=True)
def _index_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "session_maker", sessions)


def _set(client: TestClient, account: int, folder: str, query: str) -> Any:
    return client.put(
        f"{MAIL}/accounts/{account}/default-filter", json={"folder": folder, "query": query}
    )


def _view(client: TestClient, **body: Any) -> int:
    response = client.post(f"{MAIL}/views", json=body)
    assert response.status_code == 201, response.text
    return int(response.json()["id"])


def _filters(client: TestClient) -> list[dict[str, Any]]:
    response = client.get(FILTERS)
    assert response.status_code == 200, response.text
    return list(response.json()["filters"])


def _code(response: Any) -> tuple[int, str]:
    return response.status_code, str(response.json()["detail"]["code"])


def _subjects(page: dict[str, Any]) -> list[str]:
    return [m["subject"] for m in page["messages"]]


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    assert api_client.get(FILTERS).status_code == 401
    assert _set(api_client, 1, "INBOX", "is:unread").status_code == 401


def test_a_folder_and_a_view_keep_a_filter_until_cleared(user_client: TestClient) -> None:
    work = added(user_client, new_account("work"))
    view = _view(user_client, name="Work", sources=[{"account_id": work, "folder": "INBOX"}])
    assert _filters(user_client) == []

    answer = _set(user_client, work, "inbox", " -is:handled ")
    assert answer.status_code == 200, answer.text
    assert answer.json() == {
        "account_id": work,
        "folder": "INBOX",
        "view_id": None,
        "query": "-is:handled",
    }
    assert _set(user_client, work, "Archive", "is:unread").status_code == 200
    put = user_client.put(f"{MAIL}/views/{view}/default-filter", json={"query": "is:flagged"})
    assert put.json() == {
        "account_id": None,
        "folder": None,
        "view_id": view,
        "query": "is:flagged",
    }
    # Set again, it replaces the one the folder had.
    assert _set(user_client, work, "INBOX", "is:unread -is:handled").status_code == 200
    assert [(f["folder"], f["view_id"], f["query"]) for f in _filters(user_client)] == [
        ("INBOX", None, "is:unread -is:handled"),
        ("Archive", None, "is:unread"),
        (None, view, "is:flagged"),
    ]

    cleared = user_client.delete(
        f"{MAIL}/accounts/{work}/default-filter", params={"folder": "INBOX"}
    )
    assert cleared.status_code == 204
    assert user_client.delete(f"{MAIL}/views/{view}/default-filter").status_code == 204
    # Clearing a folder without one is no error.
    again = user_client.delete(f"{MAIL}/accounts/{work}/default-filter", params={"folder": "INBOX"})
    assert again.status_code == 204
    assert [f["folder"] for f in _filters(user_client)] == ["Archive"]


@pytest.mark.parametrize(
    "line",
    [
        "(is:unread",
        "is:sometimes",
        "in:Archive is:unread",
        "account:1 is:unread",
        "quarterly report",
        "from:ann OR budget",
        "   ",
    ],
)
def test_a_filter_is_a_search_line_of_criteria_the_index_answers(
    user_client: TestClient, line: str
) -> None:
    work = added(user_client, new_account("work"))
    assert _code(_set(user_client, work, "INBOX", line)) == (400, "invalid_argument")
    assert _filters(user_client) == []


def test_filters_are_the_users_own(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    their_view = _view(
        api_client, name="Admin", sources=[{"account_id": theirs, "folder": "INBOX"}]
    )
    assert _set(api_client, theirs, "INBOX", "is:unread").status_code == 200
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))

    assert _filters(api_client) == []
    assert _code(_set(api_client, theirs, "INBOX", "is:flagged")) == (404, "not_found")
    view_path = f"{MAIL}/views/{their_view}/default-filter"
    assert api_client.put(view_path, json={"query": "is:unread"}).status_code == 404
    assert api_client.delete(view_path).status_code == 404
    assert api_client.get(f"{view_path}/hidden").status_code == 404
    # Clearing another's account is refused, as setting it is: the admin's row stays.
    cleared = api_client.delete(
        f"{MAIL}/accounts/{theirs}/default-filter", params={"folder": "INBOX"}
    )
    assert _code(cleared) == (404, "not_found")
    rows = db_session.scalars(select(DefaultFilter.user_id)).all()
    assert rows == [admin.id]


def test_a_removed_accounts_filters_go_and_a_deleted_views(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    _set(user_client, work, "INBOX", "is:unread")
    _set(user_client, home, "INBOX", "is:unread")
    kept = _view(user_client, name="Both", sources=[{"account_id": work, "folder": "INBOX"}])
    gone = _view(user_client, name="Starred", query="is:flagged")
    for view in (kept, gone):
        user_client.put(f"{MAIL}/views/{view}/default-filter", json={"query": "-is:handled"})

    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    assert user_client.delete(f"{MAIL}/views/{gone}").status_code == 204
    assert [(f["account_id"], f["view_id"]) for f in _filters(user_client)] == [
        (home, None),
        (None, kept),
    ]


def test_the_filters_follow_a_folder_renamed_or_deleted(
    db_session: Session, user: User, admin: User
) -> None:
    for owner, account, path in [
        (user, 1, "Old"),
        (user, 1, "Old.Sub"),
        (user, 1, "Older"),
        (user, 1, "New"),  # a folder gone without Mailroom seeing it: gives way
        (user, 2, "Old"),
        (user, 1, "Gone"),
        (user, 1, "Gone.In"),
        (user, 1, "Gonely"),
        (admin, 1, "Old"),
    ]:
        db_session.add(DefaultFilter(user_id=owner.id, account_id=account, folder=path, query=path))
    db_session.commit()

    default_filters.rename_folder(db_session, user.id, 1, "Old", "New", ".")
    default_filters.forget_folder(db_session, user.id, 1, "Gone", ".")
    db_session.commit()
    db_session.expire_all()
    rows = db_session.scalars(select(DefaultFilter).order_by(DefaultFilter.id))
    assert [(r.user_id, r.account_id, r.folder, r.query) for r in rows] == [
        (user.id, 1, "New", "Old"),
        (user.id, 1, "New.Sub", "Old.Sub"),
        (user.id, 1, "Older", "Older"),
        (user.id, 2, "Old", "Old"),
        (user.id, 1, "Gonely", "Gonely"),
        (admin.id, 1, "Old", "Old"),
    ]


def test_a_filter_is_anded_as_one_group() -> None:
    line = "is:unread -is:handled"
    unread, not_handled = SearchTerm("unread", True), Negated(SearchTerm("handled", True))
    assert filter_lines.condition(line) == AllOf((unread, not_handled))
    assert filter_lines.applied(SearchQuery(), None) == SearchQuery()
    assert filter_lines.applied(SearchQuery(), "-is:handled") == SearchQuery(where=not_handled)
    # Read mail searched under an unread-only filter: nothing, not a conflict.
    read = SearchQuery(unread=False, where=SearchTerm("flagged", True))
    assert filter_lines.applied(read, line) == SearchQuery(
        unread=False, where=AllOf((SearchTerm("flagged", True), AllOf((unread, not_handled))))
    )


def _inbox(db_session: Session, user: User, account: int) -> None:
    inbox = ready(db_session, user, account, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="plan", thread_key="<plan>"),
            message(
                inbox,
                user.id,
                2,
                received=DAY + timedelta(hours=1),
                subject="Re: plan",
                thread_key="<plan>",
                flags=[HANDLED],
            ),
            message(
                inbox,
                user.id,
                3,
                received=DAY + timedelta(hours=2),
                subject="done",
                flags=[HANDLED],
            ),
            message(inbox, user.id, 4, received=DAY + timedelta(hours=3), subject="lunch"),
        ]
    )
    db_session.commit()


def test_a_folders_list_and_searches_there_keep_its_filter(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    _inbox(db_session, user, work)
    url = f"{MAIL}/accounts/{work}/messages"

    def listed(**params: Any) -> list[str]:
        return _subjects(user_client.get(url, params={"folder": "INBOX", **params}).json())

    # Off by default: nothing set, or not asked for, the folder lists everything.
    assert listed(default_filter=True) == ["lunch", "done", "Re: plan", "plan"]
    _set(user_client, work, "INBOX", "-is:handled")
    assert listed() == ["lunch", "done", "Re: plan", "plan"]
    assert listed(default_filter=True) == ["lunch", "plan"]
    first = user_client.get(url, params={"folder": "INBOX", "default_filter": True, "limit": 1})
    rest = listed(default_filter=True, cursor=first.json()["next_cursor"])
    assert (_subjects(first.json()), rest) == (["lunch"], ["plan"])

    def searched(**body: Any) -> list[str]:
        response = user_client.post(f"{MAIL}/search", json=body)
        assert response.status_code == 200, response.text
        return _subjects(response.json())

    here = {"account": work, "folder": "INBOX"}
    assert searched(**here, query="subject:plan", default_filter=True) == ["plan"]
    assert searched(**here, query="subject:plan") == ["Re: plan", "plan"]
    # Asking for what the filter leaves out finds nothing, rather than a conflict.
    assert searched(**here, query="is:handled", default_filter=True) == []

    hidden = f"{MAIL}/accounts/{work}/default-filter/hidden"
    assert user_client.get(hidden, params={"folder": "INBOX"}).json() == {"hidden": 2}
    # By conversation, as the list groups them: plan's conversation still shows.
    grouped = user_client.get(hidden, params={"folder": "INBOX", "group": "thread"}).json()
    assert grouped == {"hidden": 1}
    assert user_client.get(hidden, params={"folder": "Archive"}).json() == {"hidden": 0}


def test_a_views_list_and_searches_in_it_keep_its_filter(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    _inbox(db_session, user, work)
    folders = _view(user_client, name="Work", sources=[{"account_id": work, "folder": "INBOX"}])
    unread = _view(user_client, name="Plans", query="subject:plan")
    db_session.commit()
    for view in (folders, unread):
        put = user_client.put(f"{MAIL}/views/{view}/default-filter", json={"query": "-is:handled"})
        assert put.status_code == 200, put.text

    def viewed(view: int, **params: Any) -> list[str]:
        response = user_client.get(f"{MAIL}/views/{view}/messages", params=params)
        assert response.status_code == 200, response.text
        return _subjects(response.json())

    assert viewed(folders) == ["lunch", "done", "Re: plan", "plan"]
    assert viewed(folders, default_filter=True) == ["lunch", "plan"]
    assert viewed(folders, default_filter=True, unread=True) == ["lunch", "plan"]
    assert viewed(unread, default_filter=True) == ["plan"]
    searched = user_client.post(
        f"{MAIL}/search", json={"view": folders, "query": "subject:plan", "default_filter": True}
    )
    assert _subjects(searched.json()) == ["plan"]

    def hidden(view: int, **params: Any) -> int:
        response = user_client.get(f"{MAIL}/views/{view}/default-filter/hidden", params=params)
        assert response.status_code == 200, response.text
        return int(response.json()["hidden"])

    assert (hidden(folders), hidden(folders, group="thread")) == (2, 1)
    assert (hidden(unread), hidden(unread, group="thread")) == (1, 0)


def test_a_filter_without_attachments_is_the_indexs_to_answer(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    """``-has:attachment`` as a default filter: the index answers it, never asking the server
    (the test has none) for criteria it could not say."""
    work = added(user_client, new_account("work"))
    _inbox(db_session, user, work)
    db_session.query(MailIndexMessage).filter_by(uid=4).update({"has_attachments": True})
    db_session.commit()
    _set(user_client, work, "INBOX", "-has:attachment")
    folders = _view(user_client, name="Work", sources=[{"account_id": work, "folder": "INBOX"}])
    put = user_client.put(
        f"{MAIL}/views/{folders}/default-filter", json={"query": "-has:attachment"}
    )
    assert put.status_code == 200, put.text
    want = ["done", "Re: plan", "plan"]
    listed = user_client.get(
        f"{MAIL}/accounts/{work}/messages", params={"folder": "INBOX", "default_filter": True}
    )
    assert (listed.status_code, _subjects(listed.json())) == (200, want)
    viewed = user_client.get(f"{MAIL}/views/{folders}/messages", params={"default_filter": True})
    assert (viewed.status_code, _subjects(viewed.json())) == (200, want)
    searched = user_client.post(
        f"{MAIL}/search", json={"view": folders, "query": "subject:plan", "default_filter": True}
    )
    assert (searched.status_code, _subjects(searched.json())) == (200, ["Re: plan", "plan"])


# With a mail server: a folder off the index is read and counted live, and a folder's filter
# follows it renamed or deleted.


def test_a_folder_off_the_index_is_filtered_and_counted_live(mailbox: Mailbox) -> None:
    mailbox.seed(mime("one"))
    mailbox.seed(mime("two"), flags=("\\Seen",))
    mailbox.seed(mime("three"))
    assert _set(mailbox.client, 1, "INBOX", "is:unread").status_code == 200

    page = mailbox.get("/accounts/1/messages", folder="INBOX", default_filter=True)
    assert _subjects(page) == ["three", "one"]
    assert mailbox.get("/accounts/1/default-filter/hidden", folder="INBOX") == {"hidden": 1}
    counted = mailbox.client.post(
        f"{MAIL}/messages/count", json={"account": 1, "folder": "INBOX", "default_filter": True}
    )
    assert counted.json()["total"] == 2
    # A bulk action under it acts on what it matches only: the read message is left alone.
    star = {"kind": "flag", "flagged": True}
    acted = mailbox.client.post(
        f"{MAIL}/messages/bulk",
        json={
            "account": 1,
            "folder": "INBOX",
            "default_filter": True,
            "action": star,
            "expected": 2,
        },
    )
    assert acted.status_code == 200, acted.text
    assert acted.json()["done"] == 2
    starred = {
        m.subject: "\\Flagged" in m.flags
        for m in folder_contents(mailbox.server, mailbox.login, "INBOX")
    }
    assert starred == {"one": True, "two": False, "three": True}

    def searched(**body: Any) -> list[str]:
        response = mailbox.client.post(f"{MAIL}/search", json={**body, "default_filter": True})
        assert response.status_code == 200, response.text
        return _subjects(response.json())

    assert searched(account=1, folder="INBOX", query="subject:two") == []
    # Search all mail, every account or every folder, has no folder's filter.
    assert searched(query="subject:two") == ["two"]
    assert searched(account=1, folder="*", query="subject:two") == ["two"]


def test_a_folders_filter_follows_a_rename_and_a_delete(mailbox: Mailbox) -> None:
    create_folders(mailbox.server, mailbox.login, "Old", "Old/Sub", "Older", "Gone")
    for path in ("Old/Sub", "Gone", "Older"):
        assert _set(mailbox.client, 1, path, "is:unread").status_code == 200

    renamed = folder_call(mailbox, "rename", folder="Old", parent="Older", name="New")
    assert renamed.status_code == 200, renamed.text
    deleted = folder_call(mailbox, "delete", folder="Gone", messages=0)
    assert deleted.status_code == 200, deleted.text
    assert [f["folder"] for f in _filters(mailbox.client)] == ["Older/New/Sub", "Older"]
