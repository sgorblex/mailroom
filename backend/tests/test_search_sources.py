"""A search over folders the user picked (``sources`` on ``POST /mail/search``, the count, the
bulk action and the refresh): checked as a view's folders are, read from the index where it can
and live elsewhere, merged by date, with cursors bound to those folders."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import pytest

from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.mail.saved_views import MAX_SOURCES
from mailroom_core.testing import create_folders, folder_contents, mime, raw_client, seed
from tests.test_api_accounts import added, new_account
from tests.test_api_mail import MAIL, Mailbox, detail, endpoint
from tests.test_api_mail import mailbox as mailbox  # the fixture
from tests.test_mail_index_reads import ready
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User


@pytest.fixture(autouse=True)
def _index_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "session_maker", sessions)


def _post(client: TestClient, route: str, **body: Any) -> Any:
    return client.post(f"{MAIL}{route}", json=body)


def _subjects(page: dict[str, Any]) -> list[str]:
    return [m["subject"] for m in page["messages"]]


def _source(account: int, folder: str) -> dict[str, Any]:
    return {"account_id": account, "folder": folder}


# Without a mail server.


def test_sources_are_the_users_own_few_and_alone(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    mine = added(api_client, new_account("work"))
    foreign = [_source(mine, "INBOX"), _source(theirs, "INBOX")]
    for route, extra in (
        ("/search", {}),
        ("/messages/count", {}),
        ("/messages/bulk", {"action": {"kind": "trash"}, "expected": 0}),
        ("/refresh", {}),
    ):
        refused = _post(api_client, route, sources=foreign, **extra)
        assert detail(refused) == (404, "not_found"), route
        too_many = [_source(mine, f"F{n}") for n in range(MAX_SOURCES + 1)]
        assert _post(api_client, route, sources=too_many, **extra).status_code == 422
        assert _post(api_client, route, sources=[], **extra).status_code == 422

    # One scope at a time: sources, or an account and a folder, or a view.
    own = [_source(mine, "INBOX")]
    for scope in ({"account": mine}, {"folder": "Archive"}, {"view": "all_inboxes"}):
        mixed = _post(api_client, "/search", sources=own, **scope)
        assert detail(mixed) == (400, "scope_conflict")
    counted = _post(api_client, "/messages/count", sources=own, account="*")
    assert detail(counted) == (400, "scope_conflict")
    # The line names no scope of its own either.
    lined = _post(api_client, "/search", sources=own, query="in:Archive from:ada")
    assert detail(lined) == (400, "invalid_argument")


def test_picked_folders_on_the_index_answer_a_negated_attachment(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    """``-has:attachment`` over picked folders the index holds is the index's to answer: no
    IMAP criteria are asked of a server that could not say it (the test has none)."""
    work = added(user_client, new_account("work"))
    inbox = ready(db_session, user, work, "INBOX")
    at = datetime(2026, 10, 1, 9, tzinfo=UTC)
    db_session.add_all(
        message(inbox, user.id, uid, received=at.replace(hour=uid), subject=f"m{uid}", **extra)
        for uid, extra in ((1, {}), (2, {"has_attachments": True}), (3, {}))
    )
    db_session.commit()
    found = _post(user_client, "/search", sources=[_source(work, "INBOX")], query="-has:attachment")
    assert found.status_code == 200, found.text
    assert _subjects(found.json()) == ["m3", "m1"]


# Against the test Dovecot.


def _second_account(mailbox: Mailbox) -> str:
    """Account 2: another Dovecot user, its login."""
    login = mailbox.server.unique_user("sources")
    account = new_account(
        "home", login=login, password=mailbox.server.password, imap=endpoint(mailbox.server)
    )
    assert mailbox.client.post("/api/v1/accounts", json=account).status_code == 201
    return login


def _archive(mailbox: Mailbox, login: str) -> None:
    """``login``'s Archive, unless the server made it: the dev Dovecot does."""
    with raw_client(mailbox.server, login) as client:
        if not client.folder_exists("Archive"):
            client.create_folder("Archive")


@pytest.mark.integration
@pytest.mark.usefixtures("numbered_accounts")
def test_a_search_over_two_accounts_merges_the_index_with_folders_read_live(
    mailbox: Mailbox, db_session: Session, user: User
) -> None:
    home = _second_account(mailbox)
    _archive(mailbox, home)
    at = {day: datetime(2026, 10, day, 9, tzinfo=UTC) for day in range(1, 6)}
    inbox = ready(db_session, user, 1, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=at[2], subject="indexed 2"),
            message(inbox, user.id, 2, received=at[4], subject="indexed 4"),
        ]
    )
    db_session.commit()
    for day in (1, 3, 5):
        seed(mailbox.server, home, "Archive", mime(f"live {day}"), (), at[day])
    seed(mailbox.server, home, "INBOX", mime("not searched"), (), at[5])
    sources = [_source(1, "inbox"), _source(2, "Archive"), _source(2, "Missing")]

    found: list[list[str]] = []
    cursor = None
    first: dict[str, Any] = {}
    for _ in range(5):
        page = mailbox.search(sources=sources, unread=True, limit=2, cursor=cursor)
        first = first or page
        found.append(_subjects(page))
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert (found, cursor) == (
        [["live 5", "indexed 4"], ["live 3", "indexed 2"], ["live 1"]],
        None,
    )
    # A folder that is not there fails alone, as in a view.
    assert [(f["account_id"], f["folder"]) for f in first["failures"]] == [(2, "Missing")]

    # The cursor is the search's over those folders, in any order: other folders refuse it.
    again = mailbox.search(
        sources=list(reversed(sources)), unread=True, limit=2, cursor=first["next_cursor"]
    )
    assert _subjects(again) == ["live 3", "indexed 2"]
    for other in (
        {"sources": sources[:2]},
        {"sources": sources, "subfolders": True},
        {"account": 1, "folder": "INBOX"},
    ):
        refused = _post(
            mailbox.client, "/search", unread=True, cursor=first["next_cursor"], **other
        )
        assert detail(refused) == (400, "invalid_argument"), other

    # A word reads every folder live, the index never holding a body.
    worded = mailbox.search(sources=sources[:2], text="live")
    assert _subjects(worded) == ["live 5", "live 3", "live 1"]
    # Every folder of an account is one source.
    everywhere = mailbox.search(sources=[_source(2, "*")], subject="not searched")
    assert _subjects(everywhere) == ["not searched"]


@pytest.mark.integration
@pytest.mark.usefixtures("numbered_accounts")
def test_a_count_and_a_bulk_action_take_the_same_sources(mailbox: Mailbox) -> None:
    home = _second_account(mailbox)
    create_folders(mailbox.server, mailbox.login, "Lists", "Lists/Daily")
    mailbox.seed(mime("news 1"))
    mailbox.seed(mime("news 2"), "Lists/Daily")
    mailbox.seed(mime("news kept"), "Lists")
    seed(mailbox.server, home, "INBOX", mime("news 3"), ())
    seed(mailbox.server, home, "INBOX", mime("news read"), ("\\Seen",))
    read = {"kind": "flag", "seen": True}
    sources = [_source(1, "INBOX"), _source(2, "INBOX")]

    count = _post(mailbox.client, "/messages/count", sources=sources, subject="news", action=read)
    assert count.json() == {"total": 2, "failures": []}
    deep = [_source(1, "Lists/Daily"), *sources]
    counted = _post(mailbox.client, "/messages/count", sources=deep, subject="news")
    assert counted.json()["total"] == 4
    # With subfolders, each folder's: Lists takes Lists/Daily in.
    wide = _post(
        mailbox.client,
        "/messages/count",
        sources=[_source(1, "Lists")],
        subject="news",
        subfolders=True,
    )
    assert wide.json()["total"] == 2
    # A child named beside its parent's subfolders is read once; a missing folder fails alone.
    child = [_source(1, "Lists"), _source(1, "Lists/Daily"), _source(1, "Missing")]
    once = _post(
        mailbox.client, "/messages/count", sources=child, subject="news", subfolders=True
    ).json()
    assert once["total"] == 2
    assert [(f["account_id"], f["folder"]) for f in once["failures"]] == [(1, "Missing")]
    # An account's every folder takes its named ones in: nothing is counted twice.
    every = _post(mailbox.client, "/messages/count", sources=[_source(1, "*")], subject="news")
    both_ways = [_source(1, "INBOX"), _source(1, "*"), _source(1, "Lists")]
    again = _post(mailbox.client, "/messages/count", sources=both_ways, subject="news")
    assert again.json()["total"] == every.json()["total"] == 3
    # One source alone is refused as one folder is.
    alone = {"subject": "news", "action": read, "expected": 0}
    missing = _post(mailbox.client, "/messages/bulk", sources=[_source(1, "Missing")], **alone)
    named = _post(mailbox.client, "/messages/bulk", account=1, folder="Missing", **alone)
    assert detail(missing) == detail(named)
    assert missing.status_code == 404

    changed = _post(
        mailbox.client, "/messages/bulk", sources=sources, subject="news", action=read, expected=3
    )
    assert detail(changed) == (409, "count_changed")
    done = _post(
        mailbox.client, "/messages/bulk", sources=sources, subject="news", action=read, expected=2
    ).json()
    assert (done["done"], done["remaining"], done["failures"]) == (2, 0, [])
    assert sorted((g["account"], g["folder"]) for g in done["results"]) == [
        (1, "INBOX"),
        (2, "INBOX"),
    ]
    unseen = [
        m.subject
        for login in (mailbox.login, home)
        for m in folder_contents(mailbox.server, login, "INBOX")
        if "\\Seen" not in m.flags
    ]
    assert unseen == []
    # The others were not searched.
    lists = folder_contents(mailbox.server, mailbox.login, "Lists/Daily")
    assert ["\\Seen" in m.flags for m in lists] == [False]

    # A move from several folders of an account leaves its destination out.
    _archive(mailbox, mailbox.login)
    mailbox.seed(mime("news 4"), "Archive")
    both = [_source(1, "Lists/Daily"), _source(1, "Archive")]
    move = {"kind": "move", "folder": "Archive"}
    moving = _post(mailbox.client, "/messages/count", sources=both, subject="news", action=move)
    assert moving.json()["total"] == 1

    refreshed = _post(mailbox.client, "/refresh", sources=both, subfolders=True)
    assert (refreshed.status_code, refreshed.json()) == (202, {"refresh_id": None})
    every_folder = _post(mailbox.client, "/refresh", sources=[_source(1, "*"), _source(1, "Lists")])
    assert every_folder.status_code == 202

    # A move from several folders of an account takes each one's matching mail.
    lists = [_source(1, "Lists/Daily"), _source(1, "Lists")]
    total = _post(mailbox.client, "/messages/count", sources=lists, subject="news", action=move)
    assert total.json()["total"] == 2
    moved = _post(
        mailbox.client, "/messages/bulk", sources=lists, subject="news", action=move, expected=2
    ).json()
    assert (moved["done"], moved["remaining"], moved["failures"]) == (2, 0, [])
    archived = folder_contents(mailbox.server, mailbox.login, "Archive")
    assert sorted(m.subject for m in archived) == ["news 2", "news 4", "news kept"]
