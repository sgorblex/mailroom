"""Saved views and *All inboxes* (``docs/requirements/mail-client.md``, *Views*): creating,
renaming, changing, ordering and deleting them, only the user's own; their messages read from the
index only, merged newest first across folders with a cursor, the folders off the index named;
Gmail's INBOX and labels read from All Mail's rows, each listed under its own; an account's
folders dropped with it."""

from __future__ import annotations

import base64
import json
import logging
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, cast

import pytest
from sqlalchemy import select

from mailroom.auth.sessions import SESSION_COOKIE_NAME, create_session
from mailroom.mail import view_scopes
from mailroom.mail.index import reads
from mailroom.mail.index.reads import IndexCursor, decode_cursor
from mailroom.mail.saved_views import MAX_VIEWS
from mailroom.mail.service import read as read_service
from mailroom.mail.service import views as views_service
from mailroom.mail.service.views import view_sources
from mailroom.models import MailIndexFolder, SavedView
from mailroom_core.mail import (
    MailError,
    MessageRef,
    MessageSummary,
    Page,
    PageFailure,
    Position,
    SearchQuery,
    Source,
    cursor_failures,
    format_ref,
)
from mailroom_core.mail import decode_cursor as decode_live_cursor
from mailroom_core.mail import encode_cursor as encode_live_cursor
from mailroom_core.testing import create_folders, mime, seed
from tests.test_api_accounts import added, new_account
from tests.test_api_mail import MAIL, Mailbox, create_archive
from tests.test_api_mail import mailbox as mailbox  # the fixture
from tests.test_mail_index_reads import ALL_MAIL, GMAIL, UTC_ZONE, folder, ready
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User

VIEWS = f"{MAIL}/views"
DAY = datetime(2026, 11, 20, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _index_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "session_maker", sessions)


def _create(client: TestClient, **body: Any) -> tuple[int, Any]:
    response = client.post(VIEWS, json=body)
    return response.status_code, response.json()


def _code(response: Any) -> str:
    return str(response.json()["detail"]["code"])


def _subjects(page: dict[str, Any]) -> list[str]:
    return [m["subject"] for m in page["messages"]]


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    assert api_client.get(VIEWS).status_code == 401
    assert _create(api_client, name="x", query="is:unread")[0] == 401
    assert api_client.get(f"{VIEWS}/all_inboxes/messages").status_code == 401


def test_a_user_keeps_names_orders_and_deletes_views(
    user_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    work = added(user_client, new_account("work"))
    status, lists = _create(
        user_client,
        name=" Lists ",
        sources=[
            {"account_id": work, "folder": "inbox"},
            {"account_id": work, "folder": "Lists/Secret"},
            {"account_id": work, "folder": "INBOX"},
        ],
    )
    assert status == 201
    assert lists == {
        "id": lists["id"],
        "name": "Lists",
        "sources": [
            {"account_id": work, "folder": "INBOX"},
            {"account_id": work, "folder": "Lists/Secret"},
        ],
        "query": None,
        "subfolders": False,
        "position": 0,
    }
    status, unread = _create(user_client, name="Unread", query="is:unread from:ada")
    assert (status, unread["query"], unread["sources"], unread["position"]) == (
        201,
        "is:unread from:ada",
        None,
        1,
    )
    assert "Lists/Secret" not in caplog.text
    assert "ada" not in caplog.text

    names = [v["name"] for v in user_client.get(VIEWS).json()["views"]]
    assert names == ["Lists", "Unread"]

    renamed = user_client.patch(f"{VIEWS}/{unread['id']}", json={"name": "New"})
    assert renamed.json()["name"] == "New"
    taken = user_client.patch(f"{VIEWS}/{unread['id']}", json={"name": "Lists"})
    assert (taken.status_code, _code(taken)) == (409, "view_name_taken")
    assert _create(user_client, name="Lists", query="is:flagged")[0] == 409
    switched = user_client.patch(
        f"{VIEWS}/{unread['id']}", json={"sources": [{"account_id": work, "folder": "Archive"}]}
    )
    assert (switched.json()["query"], switched.json()["sources"]) == (
        None,
        [{"account_id": work, "folder": "Archive"}],
    )

    ordered = user_client.put(f"{VIEWS}/order", json={"view_ids": [unread["id"], lists["id"]]})
    assert [(v["name"], v["position"]) for v in ordered.json()["views"]] == [
        ("New", 0),
        ("Lists", 1),
    ]
    partial = user_client.put(f"{VIEWS}/order", json={"view_ids": [lists["id"]]})
    assert (partial.status_code, _code(partial)) == (400, "invalid_order")

    assert user_client.delete(f"{VIEWS}/{unread['id']}").status_code == 204
    assert [(v["name"], v["position"]) for v in user_client.get(VIEWS).json()["views"]] == [
        ("Lists", 0)
    ]
    assert user_client.delete(f"{VIEWS}/{unread['id']}").status_code == 404


def test_a_view_is_folders_or_a_search_the_index_answers(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    assert _create(user_client, name="x")[0] == 422
    assert _create(user_client, name="x", sources=[])[0] == 422
    assert _create(user_client, name=" ", query="is:unread")[0] == 400
    assert (
        user_client.post(VIEWS, json={"name": "x", "query": "is:x", "extra": 1}).status_code == 422
    )
    for query in ('from:"ada', "is:sometimes", "board meeting"):
        status, body = _create(user_client, name="x", query=query)
        assert (status, body["detail"]["code"]) == (400, "invalid_argument"), query
    status, body = _create(
        user_client, name="x", sources=[{"account_id": work + 100, "folder": "INBOX"}]
    )
    assert (status, body["detail"]["code"]) == (404, "not_found")

    _, unread = _create(user_client, name="Unread", query="is:unread")
    _, flagged = _create(user_client, name="Flagged", query="is:flagged")
    assert user_client.patch(f"{VIEWS}/{unread['id']}", json={}).status_code == 422
    texted = user_client.patch(f"{VIEWS}/{unread['id']}", json={"query": "board meeting"})
    assert (texted.status_code, _code(texted)) == (400, "invalid_argument")
    twice = user_client.put(f"{VIEWS}/order", json={"view_ids": [unread["id"], unread["id"]]})
    assert (twice.status_code, _code(twice)) == (400, "invalid_order")

    # A line saved before the syntax changed is refused, not a failure of the server.
    stored = db_session.get(SavedView, flagged["id"])
    assert stored is not None
    stored.query = 'from:"ada'
    db_session.commit()
    broken = user_client.get(f"{VIEWS}/{flagged['id']}/messages")
    assert (broken.status_code, _code(broken)) == (400, "invalid_argument")

    db_session.add_all(
        SavedView(user_id=user.id, name=f"v{n}", query="is:unread", position=n)
        for n in range(2, MAX_VIEWS)
    )
    db_session.commit()
    status, body = _create(user_client, name="One more", query="is:unread")
    assert (status, body["detail"]["code"]) == (400, "too_many_views")


def test_views_are_the_users_own(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    _, view = _create(api_client, name="Admin", sources=[{"account_id": theirs, "folder": "INBOX"}])
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    assert api_client.get(VIEWS).json() == {"views": []}
    assert api_client.get(f"{VIEWS}/{view['id']}/messages").status_code == 404
    assert api_client.patch(f"{VIEWS}/{view['id']}", json={"name": "Mine"}).status_code == 404
    assert api_client.delete(f"{VIEWS}/{view['id']}").status_code == 404
    status, body = _create(
        api_client, name="Theirs", sources=[{"account_id": theirs, "folder": "INBOX"}]
    )
    assert (status, body["detail"]["code"]) == (404, "not_found")
    reordered = api_client.put(f"{VIEWS}/order", json={"view_ids": [view["id"]]})
    assert reordered.status_code == 400


def test_all_inboxes_merge_the_indexed_inboxes_newest_first(
    user_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    unindexed = added(user_client, new_account("old"))
    work_inbox = ready(db_session, user, work, "INBOX")
    home_inbox = ready(db_session, user, home, "INBOX", uid_validity=9)
    ready(db_session, user, unindexed, "INBOX", state="syncing")
    archive = ready(db_session, user, work, "Archive")
    theirs = ready(db_session, admin, work, "INBOX")
    db_session.add_all(
        [
            message(work_inbox, user.id, 1, received=DAY, subject="w1"),
            message(home_inbox, user.id, 1, received=DAY + timedelta(hours=1), subject="h1"),
            message(work_inbox, user.id, 2, received=DAY + timedelta(hours=2), subject="w2"),
            message(archive, user.id, 3, received=DAY + timedelta(hours=3), subject="archived"),
            message(theirs, admin.id, 4, received=DAY + timedelta(hours=4), subject="theirs"),
        ]
    )
    db_session.commit()

    url = f"{VIEWS}/all_inboxes/messages"
    first = user_client.get(url, params={"limit": 2}).json()
    assert _subjects(first) == ["w2", "h1"]
    assert first["not_indexed"] == [{"account_id": unindexed, "folder": "INBOX"}]
    assert first["failures"] == []
    assert first["messages"][1]["ref"] == format_ref(MessageRef(home, "INBOX", 9, 1))
    second = user_client.get(url, params={"limit": 2, "cursor": first["next_cursor"]}).json()
    assert (_subjects(second), second["next_cursor"], second["not_indexed"]) == (["w1"], None, [])

    rebuilt = db_session.get(MailIndexFolder, home_inbox)
    assert rebuilt is not None
    rebuilt.uid_validity = 10
    db_session.commit()
    stale = user_client.get(url, params={"limit": 2, "cursor": first["next_cursor"]})
    assert (stale.status_code, _code(stale)) == (409, "stale_reference")
    assert _code(user_client.get(url, params={"cursor": "not a cursor"})) == "invalid_argument"


def test_all_inboxes_take_in_subfolders_when_asked(
    user_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    folders = {
        (work, "INBOX"): ready(db_session, user, work, "INBOX"),
        (work, "INBOX/Lists"): ready(db_session, user, work, "INBOX/Lists", inbox_subfolder=True),
        (work, "INBOX/Trash"): ready(db_session, user, work, "INBOX/Trash"),
        (home, "INBOX"): ready(db_session, user, home, "INBOX"),
        (home, "INBOX.A.B"): ready(db_session, user, home, "INBOX.A.B", inbox_subfolder=True),
    }
    theirs = ready(db_session, admin, work, "INBOX/Theirs", inbox_subfolder=True)
    for n, ((_, path), folder_id) in enumerate(folders.items()):
        received = DAY + timedelta(hours=n)
        db_session.add(message(folder_id, user.id, 1, received=received, subject=path))
    db_session.add(message(theirs, admin.id, 1, received=DAY, subject="theirs"))
    db_session.commit()

    url = f"{VIEWS}/all_inboxes/messages"
    assert _subjects(user_client.get(url).json()) == ["INBOX", "INBOX"]
    first = user_client.get(url, params={"subfolders": True, "limit": 3}).json()
    assert _subjects(first) == ["INBOX.A.B", "INBOX", "INBOX/Lists"]
    assert (first["not_indexed"], first["failures"]) == ([], [])
    params = {"subfolders": True, "limit": 3, "cursor": first["next_cursor"]}
    assert _subjects(user_client.get(url, params=params).json()) == ["INBOX"]

    # A search in All inboxes reads what its list reads.
    everything = _search(user_client, view="all_inboxes", subfolders=True, unread=True).json()
    assert (len(_subjects(everything)), everything["failures"]) == (4, [])
    lists = _search(user_client, view="all_inboxes", subfolders=True, subject="Lists").json()
    assert _subjects(lists) == ["INBOX/Lists"]
    assert _subjects(_search(user_client, view="all_inboxes", subject="Lists").json()) == []

    # An account removed takes its subfolders along.
    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    left = user_client.get(url, params={"subfolders": True}).json()
    assert _subjects(left) == ["INBOX.A.B", "INBOX"]


def test_subfolders_are_all_inboxes_only(user_client: TestClient) -> None:
    work = added(user_client, new_account("work"))
    _, own = _create(user_client, name="Own", sources=[{"account_id": work, "folder": "INBOX"}])
    page = user_client.get(f"{VIEWS}/{own['id']}/messages", params={"subfolders": True})
    assert (page.status_code, _code(page)) == (400, "invalid_argument")
    assert user_client.get(f"{VIEWS}/{own['id'] + 1}/messages?subfolders=1").status_code == 404
    assert _search(user_client, view=own["id"], subfolders=True).status_code == 422
    for scope in ({"account": "*"}, {"folder": "INBOX"}):
        assert _search(user_client, view="all_inboxes", **scope).status_code == 422
    assert _search(user_client, view="inboxes").status_code == 422


def test_a_saved_view_reads_its_folders_or_its_search(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    inbox = ready(db_session, user, work, "INBOX")
    archive = ready(db_session, user, home, "Archive")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="read", flags=["\\Seen"]),
            message(archive, user.id, 2, received=DAY + timedelta(hours=1), subject="kept"),
            message(inbox, user.id, 3, received=DAY + timedelta(hours=2), subject="new"),
        ]
    )
    db_session.commit()

    _, folders = _create(
        user_client,
        name="Both",
        sources=[
            {"account_id": work, "folder": "INBOX"},
            {"account_id": home, "folder": "Archive"},
            {"account_id": home, "folder": "Projects"},
        ],
    )
    page = user_client.get(f"{VIEWS}/{folders['id']}/messages").json()
    assert _subjects(page) == ["new", "kept", "read"]
    # A folder without a row of an indexed account may be a Gmail label: the server is asked.
    assert page["not_indexed"] == []
    assert page["failures"] == [{"account_id": home, "folder": "Projects", "code": "unreachable"}]

    _, unread = _create(user_client, name="Unread", query="is:unread")
    assert _subjects(user_client.get(f"{VIEWS}/{unread['id']}/messages").json()) == ["new"]
    _, everywhere = _create(user_client, name="Home", query="account:home@example.org in:Archive")
    assert _subjects(user_client.get(f"{VIEWS}/{everywhere['id']}/messages").json()) == ["kept"]
    _, nobody = _create(user_client, name="Nobody", query="account:nobody")
    missing = user_client.get(f"{VIEWS}/{nobody['id']}/messages")
    assert (missing.status_code, _code(missing)) == (404, "not_found")


def _search(client: TestClient, **body: Any) -> Any:
    return client.post(f"{MAIL}/search", json=body)


def test_a_search_in_a_view_reads_its_folders_only(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    inbox = ready(db_session, user, work, "INBOX")
    archive = ready(db_session, user, home, "Archive")
    other = ready(db_session, user, home, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="read", flags=["\\Seen"]),
            message(archive, user.id, 2, received=DAY + timedelta(hours=1), subject="kept"),
            message(inbox, user.id, 3, received=DAY + timedelta(hours=2), subject="new"),
            message(other, user.id, 4, received=DAY + timedelta(hours=3), subject="elsewhere"),
        ]
    )
    db_session.commit()
    sources = [{"account_id": work, "folder": "INBOX"}, {"account_id": home, "folder": "Archive"}]
    _, both = _create(user_client, name="Both", sources=sources)

    first = _search(user_client, view=both["id"], unread=True, limit=1).json()
    assert (_subjects(first), first["failures"]) == (["new"], [])
    cursor = first["next_cursor"]
    second = _search(user_client, view=both["id"], unread=True, limit=1, cursor=cursor).json()
    assert (_subjects(second), second["next_cursor"]) == (["kept"], None)
    grouped = _search(user_client, view=both["id"], subject="kept", group="thread").json()
    assert (_subjects(grouped), len(grouped["conversations"])) == (["kept"], 1)

    # An account removed leaves the view with none of its folders: nothing is found, or refused.
    _, only = _create(user_client, name="Only", sources=sources[:1])
    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    page = _search(user_client, view=only["id"], unread=True).json()
    assert (page["messages"], page["next_cursor"], page["failures"]) == ([], None, [])
    assert _subjects(_search(user_client, view=both["id"], unread=True).json()) == ["kept"]


def test_a_search_in_a_view_is_refused_unless_it_is_the_users_view_of_folders(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    _, view = _create(api_client, name="Admin", sources=[{"account_id": theirs, "folder": "INBOX"}])
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    assert _search(api_client, view=view["id"]).status_code == 404
    assert _search(api_client, view=0).status_code == 422
    mine = added(api_client, new_account("work"))
    _, own = _create(api_client, name="Own", sources=[{"account_id": mine, "folder": "INBOX"}])
    for scope in ({"account": mine}, {"folder": "INBOX"}, {"subfolders": True}):
        assert _search(api_client, view=own["id"], **scope).status_code == 422
    _, query = _create(api_client, name="Unread", query="is:unread")
    refused = _search(api_client, view=query["id"])
    assert (refused.status_code, _code(refused)) == (400, "invalid_argument")
    broken = _search(api_client, view=own["id"], text="a\r\nb")
    assert (broken.status_code, _code(broken)) == (400, "invalid_argument")
    # A count or a bulk action acts on a folder or a search's own scope only.
    counted = api_client.post(f"{MAIL}/messages/count", json={"view": own["id"]})
    assert counted.status_code == 422


def test_a_view_keeps_a_search_in_its_folders(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    inbox = ready(db_session, user, work, "INBOX")
    archive = ready(db_session, user, home, "Archive")
    other = ready(db_session, user, home, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="read", flags=["\\Seen"]),
            message(archive, user.id, 2, received=DAY + timedelta(hours=1), subject="kept"),
            message(inbox, user.id, 3, received=DAY + timedelta(hours=2), subject="new"),
            message(other, user.id, 4, received=DAY + timedelta(hours=3), subject="elsewhere"),
        ]
    )
    db_session.commit()
    sources = [{"account_id": work, "folder": "INBOX"}, {"account_id": home, "folder": "Archive"}]
    status, view = _create(user_client, name="Unread here", sources=sources, query="is:unread")
    assert (status, view["sources"], view["query"]) == (201, sources, "is:unread")
    assert [v["query"] for v in user_client.get(VIEWS).json()["views"]] == ["is:unread"]

    # Its search, read in those folders only: not the read one, nor INBOX of the other account.
    page = user_client.get(f"{VIEWS}/{view['id']}/messages").json()
    assert (_subjects(page), page["failures"]) == (["new", "kept"], [])
    starred = user_client.get(f"{VIEWS}/{view['id']}/messages", params={"flagged": True})
    assert _subjects(starred.json()) == []
    # A search in it reads its folders, with the criteria the caller gives.
    searched = _search(user_client, view=view["id"], subject="read").json()
    assert _subjects(searched) == ["read"]
    refreshed = user_client.post(f"{MAIL}/refresh", json={"view": view["id"]})
    assert refreshed.status_code == 202

    # The folders say where: no in: or account: beside them; nor words, as any view.
    for query in ("in:Archive is:unread", f"account:{work} is:unread", "board meeting"):
        status, body = _create(user_client, name="x", sources=sources, query=query)
        assert (status, body["detail"]["code"]) == (400, "invalid_argument"), query
    _, deep = _create(user_client, name="Deep", sources=sources, query="is:unread", subfolders=True)
    assert deep["subfolders"] is True

    # Changed, what is given is the view: folders alone drop its search, both keep both.
    url = f"{VIEWS}/{view['id']}"
    changed = user_client.patch(url, json={"sources": sources[:1], "query": "is:flagged"}).json()
    assert (changed["sources"], changed["query"]) == (sources[:1], "is:flagged")
    refused = user_client.patch(url, json={"sources": sources, "query": "in:Archive"})
    assert (refused.status_code, _code(refused)) == (400, "invalid_argument")
    folders = user_client.patch(url, json={"sources": sources}).json()
    assert (folders["sources"], folders["query"]) == (sources, None)
    search = user_client.patch(url, json={"query": "in:Archive is:unread"}).json()
    assert (search["sources"], search["query"]) == (None, "in:Archive is:unread")


def test_a_blank_search_beside_folders_is_none(user_client: TestClient) -> None:
    """As a blank search alone reads its scope whole, a blank one beside folders reads them
    whole: the view is of folders, never one keeping ``""``."""
    work = added(user_client, new_account("work"))
    sources = [{"account_id": work, "folder": "INBOX"}]
    status, view = _create(user_client, name="Blank", sources=sources, query="  ")
    assert (status, view["sources"], view["query"]) == (201, sources, None)
    url = f"{VIEWS}/{view['id']}"
    kept = user_client.patch(url, json={"sources": sources, "query": "is:unread"}).json()
    assert kept["query"] == "is:unread"
    cleared = user_client.patch(url, json={"sources": sources, "query": " "}).json()
    assert (cleared["sources"], cleared["query"], cleared["subfolders"]) == (sources, None, False)
    # Subfolders are a search's: a blank one beside folders takes none in.
    deep = user_client.patch(url, json={"sources": sources, "query": " ", "subfolders": True})
    assert (deep.status_code, _code(deep)) == (400, "invalid_argument")


def test_a_views_search_refused_names_the_search(user_client: TestClient) -> None:
    work = added(user_client, new_account("work"))
    sources = [{"account_id": work, "folder": "INBOX"}]
    for query, syntax in (
        ("in:Archive", None),
        ("board meeting", None),
        ("is:nothing", "bad_value"),
    ):
        status, body = _create(user_client, name="x", sources=sources, query=query)
        assert (status, body["detail"]["field"]) == (400, "query"), query
        assert body["detail"].get("syntax") == syntax, query
    status, body = _create(user_client, name=" ", sources=sources, query="is:unread")
    assert (status, "field" in body["detail"]) == (400, False)


def test_a_view_keeping_a_search_reads_its_folders_subfolders(
    mailbox: Mailbox, db_session: Session, user: User
) -> None:
    create_folders(mailbox.server, mailbox.login, "Projects", "Other", "Lone")
    listed = mailbox.get("/accounts/1/folders")["folders"]
    delimiter = next(f["delimiter"] for f in listed if f["path"] == "INBOX")
    sub, deep = f"Projects{delimiter}A", f"Other{delimiter}B"
    create_folders(mailbox.server, mailbox.login, sub, deep)
    ids = {path: ready(db_session, user, 1, path) for path in ("Projects", sub, deep, "Lone")}
    db_session.add_all(
        [
            message(ids["Projects"], user.id, 1, received=DAY, subject="top"),
            message(ids[sub], user.id, 2, received=DAY + timedelta(hours=1), subject="below"),
            message(
                ids[sub],
                user.id,
                3,
                received=DAY + timedelta(hours=2),
                subject="below read",
                flags=["\\Seen"],
            ),
            message(ids[deep], user.id, 4, received=DAY + timedelta(hours=3), subject="deeper"),
            message(ids["Lone"], user.id, 5, received=DAY + timedelta(hours=4), subject="lone"),
        ]
    )
    db_session.commit()
    sources = [{"account_id": 1, "folder": "Projects"}, {"account_id": 1, "folder": "Other"}]
    _, view = _create(
        mailbox.client, name="Deep", sources=sources, query="is:unread", subfolders=True
    )

    # Each of its folders with its subfolders, its search the criteria: not the read one.
    page = mailbox.get(f"/views/{view['id']}/messages")
    assert (_subjects(page), page["failures"]) == (["deeper", "below", "top"], [])
    # A search in it reads them so too, the caller giving the criteria.
    searched = mailbox.search(view=view["id"], subject="below")
    assert sorted(_subjects(searched)) == ["below", "below read"]

    # An account's every folder takes its subfolders in already: none asked for it.
    _, every = _create(
        mailbox.client,
        name="Every",
        sources=[{"account_id": 1, "folder": "*"}],
        query="is:unread",
        subfolders=True,
    )
    whole = mailbox.get(f"/views/{every['id']}/messages")
    assert (_subjects(whole), whole["failures"]) == (["lone", "deeper", "below", "top"], [])
    assert _subjects(mailbox.search(view=every["id"], subject="lone")) == ["lone"]


def test_a_view_keeping_a_search_follows_its_folders(db_session: Session, user: User) -> None:
    accounts = [_account(1, "Work", "w@example.org"), _account(2, None, "h@example.org")]
    for position, (name, sources) in enumerate(
        [("Moved", [[1, "Old"], [2, "Old"]]), ("Gone", [[1, "Gone"]]), ("Away", [[2, "INBOX"]])]
    ):
        db_session.add(
            SavedView(
                user_id=user.id, name=name, sources=sources, query="is:unread", position=position
            )
        )
    db_session.commit()

    view_scopes.rename_folder(db_session, user.id, 1, accounts, "Old", "New", ".")
    view_scopes.forget_folder(db_session, user.id, 1, accounts, "Gone", ".")
    view_scopes.forget_account(db_session, user.id, 2, accounts)
    db_session.commit()
    db_session.expire_all()
    rows = db_session.scalars(
        select(SavedView).where(SavedView.user_id == user.id).order_by(SavedView.position)
    )
    # A view left with no folder stays, its search kept, listing nothing until given folders.
    assert [(v.name, v.sources, v.query) for v in rows] == [
        ("Moved", [[1, "New"]], "is:unread"),
        ("Gone", [], "is:unread"),
        ("Away", [], "is:unread"),
    ]


def test_a_removed_accounts_folders_leave_the_views(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    _, view = _create(
        user_client,
        name="Both",
        sources=[{"account_id": work, "folder": "INBOX"}, {"account_id": home, "folder": "INBOX"}],
    )
    _create(user_client, name="Search", query="is:unread")
    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    kept = {v["name"]: v["sources"] for v in user_client.get(VIEWS).json()["views"]}
    assert kept == {"Both": [{"account_id": home, "folder": "INBOX"}], "Search": None}
    assert user_client.delete(f"/api/v1/accounts/{home}").status_code == 204
    emptied = user_client.get(f"{VIEWS}/{view['id']}/messages").json()
    assert (emptied["messages"], emptied["not_indexed"]) == ([], [])
    rows = db_session.scalars(select(SavedView).where(SavedView.user_id == user.id))
    assert len(rows.all()) == 2


def test_gmail_folders_are_read_from_all_mail_by_their_labels(
    db_session: Session, user: User
) -> None:
    every = ready(db_session, user, 1, ALL_MAIL)
    ready(db_session, user, 2, "INBOX")

    def folders(account: int) -> list[Any]:
        if account == 2:
            raise MailError("unreachable")
        return GMAIL

    connections: Any = SimpleNamespace(
        folders=folders, capabilities=lambda account: SimpleNamespace(gmail=account == 1)
    )
    wanted = [Source(1, "INBOX"), Source(1, "Work"), Source(1, "[Gmail]/Spam"), Source(2, "*")]
    picked, failures, not_indexed = view_sources(db_session, connections, user.id, wanted)
    assert [(s.folder_id, s.labels, s.live, s.listed) for s in picked] == [
        (every, ("Work", "\\Inbox"), ("INBOX", "Work"), (("\\Inbox", "INBOX"), ("Work", "Work")))
    ]
    assert not_indexed == [Source(1, "[Gmail]/Spam")]
    assert [(f.account, f.folder, f.code) for f in failures] == [(2, "*", "unreachable")]

    whole, _, _ = view_sources(db_session, connections, user.id, [Source(1, "*")])
    assert [(s.folder, s.labels) for s in whole] == [(ALL_MAIL, None)]


def test_a_view_of_gmail_labels_lists_each_row_under_its_label(
    db_session: Session, user: User
) -> None:
    every = ready(db_session, user, 1, ALL_MAIL)
    inbox = ready(db_session, user, 2, "INBOX")
    db_session.add_all(
        [
            message(every, user.id, 1, labels=["\\Inbox"], received=DAY),
            message(every, user.id, 2, labels=["Work"], received=DAY + timedelta(hours=1)),
            message(
                every, user.id, 3, labels=["\\Inbox", "Work"], received=DAY + timedelta(hours=2)
            ),
            message(every, user.id, 4, labels=[], received=DAY + timedelta(hours=3)),
            message(inbox, user.id, 5, received=DAY + timedelta(hours=4)),
        ]
    )
    db_session.commit()
    connections: Any = SimpleNamespace(
        folders=lambda _: GMAIL, capabilities=lambda account: SimpleNamespace(gmail=account == 1)
    )

    def rows(*wanted: Source, group: bool = False) -> list[Any]:
        picked, _, _ = view_sources(db_session, connections, user.id, wanted)
        return reads.read_page_rows(
            db_session, user.id, picked, None, zone=UTC_ZONE, limit=10, group=group
        )

    def listed(found: list[Any]) -> list[tuple[int, str, str | None]]:
        return [
            (summary.uid, summary.folder, cast("reads.ListedSummary", summary).listed_folder)
            for summary, _, _ in found
        ]

    # Two labels and another account's folder: each label's row under its own, one carrying
    # both under the first the view names; its ref All Mail's, acted on in that folder.
    wanted = (Source(1, "Work"), Source(1, "INBOX"), Source(2, "INBOX"))
    picked, _, _ = view_sources(db_session, connections, user.id, wanted)
    assert [(s.account, s.listed) for s in picked] == [
        (1, (("Work", "Work"), ("\\Inbox", "INBOX"))),
        (2, ()),
    ]
    assert listed(rows(*wanted)) == [
        (5, "INBOX", None),
        (3, ALL_MAIL, "Work"),
        (2, ALL_MAIL, "Work"),
        (1, ALL_MAIL, "INBOX"),
    ]
    grouped = {c.refs[0]: c.listed_folders for _, _, c in rows(*wanted, group=True)}
    assert grouped[format_ref(MessageRef(1, ALL_MAIL, 7, 1))] == {
        format_ref(MessageRef(1, ALL_MAIL, 7, 1)): "INBOX"
    }
    assert grouped[format_ref(MessageRef(2, "INBOX", 7, 5))] == {}
    # The next page's cursor keeps where each row is listed.
    resumed = decode_cursor(IndexCursor.index(picked, (DAY, every, 3), [], {}).encode())
    assert resumed is not None
    assert resumed.sources == tuple(picked)

    # With All Mail itself, every row comes, listed under none.
    for both in [
        (Source(1, "Work"), Source(1, ALL_MAIL)),
        (Source(1, ALL_MAIL), Source(1, "Work")),
    ]:
        [whole], _, _ = view_sources(db_session, connections, user.id, both)
        assert (whole.labels, whole.listed) == (None, ())
        assert listed(rows(*both)) == [(uid, ALL_MAIL, None) for uid in (4, 3, 2, 1)]


def test_folders_and_views_read_by_conversation(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    inbox = ready(db_session, user, work, "INBOX")
    archive = ready(db_session, user, work, "Archive")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="plan", thread_key="<plan>"),
            message(archive, user.id, 2, received=DAY + timedelta(hours=1), thread_key="<plan>"),
            message(inbox, user.id, 3, received=DAY + timedelta(hours=2), subject="lunch"),
            message(
                inbox,
                user.id,
                4,
                received=DAY + timedelta(hours=3),
                subject="Re: plan",
                thread_key="<plan>",
                flags=["\\Seen"],
            ),
        ]
    )
    db_session.commit()
    ref = {uid: format_ref(MessageRef(work, "INBOX", 7, uid)) for uid in (1, 3, 4)}

    url = f"{MAIL}/accounts/{work}/messages"
    flat = user_client.get(url, params={"folder": "INBOX"}).json()
    assert (_subjects(flat), flat["conversations"]) == (["Re: plan", "lunch", "plan"], None)
    first = user_client.get(url, params={"folder": "INBOX", "group": "thread", "limit": 1}).json()
    assert _subjects(first) == ["Re: plan"]
    assert first["conversations"] == [
        {
            "count": 2,
            "unread": 1,
            "participants": ["Ann"],
            "has_attachments": False,
            "flagged": False,
            "refs": [ref[4], ref[1]],
            "listed_folders": {},
            # Ann wrote both.
            "latest_from_new_sender": False,
            "scheduled": None,
        }
    ]
    params = {"folder": "INBOX", "group": "thread", "cursor": first["next_cursor"]}
    rest = user_client.get(url, params=params).json()
    assert (_subjects(rest), rest["next_cursor"]) == (["lunch"], None)
    assert [c["refs"] for c in rest["conversations"]] == [[ref[3]]]
    assert user_client.get(url, params={"group": "flat"}).status_code == 422

    searched = user_client.post(
        f"{MAIL}/search",
        json={"account": work, "folder": "INBOX", "unread": True, "group": "thread"},
    ).json()
    assert [(c["count"], c["refs"]) for c in searched["conversations"]] == [
        (1, [ref[3]]),
        (1, [ref[1]]),
    ]

    _, both = _create(
        user_client,
        name="Both",
        sources=[
            {"account_id": work, "folder": "INBOX"},
            {"account_id": work, "folder": "Archive"},
        ],
    )
    viewed = user_client.get(f"{VIEWS}/{both['id']}/messages", params={"group": "thread"}).json()
    assert _subjects(viewed) == ["Re: plan", "lunch"]
    assert viewed["conversations"][0]["refs"] == [
        ref[4],
        format_ref(MessageRef(work, "Archive", 7, 2)),
        ref[1],
    ]
    assert viewed["not_indexed"] == []


def test_lists_searches_and_views_read_oldest_first(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    inbox = ready(db_session, user, work, "INBOX", role="inbox")
    sent = ready(db_session, user, work, "Sent", role="sent")
    hours = [timedelta(hours=n) for n in range(4)]
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="plan", thread_key="<plan>"),
            # At the same time as the next: by UID.
            message(inbox, user.id, 2, received=DAY + hours[1], subject="lunch"),
            message(inbox, user.id, 3, received=DAY + hours[1], subject="dinner"),
            message(
                inbox,
                user.id,
                4,
                received=DAY + hours[3],
                subject="Re: plan",
                thread_key="<plan>",
            ),
            message(sent, user.id, 1, received=DAY, subject="s1"),
            message(sent, user.id, 2, received=DAY + hours[1], subject="s2"),
        ]
    )
    db_session.commit()

    def pages(read: Any) -> list[str]:
        subjects: list[str] = []
        cursor: str | None = None
        while True:
            page = read(cursor)
            assert page["order"] == "oldest"
            subjects += _subjects(page)
            cursor = page["next_cursor"]
            if cursor is None:
                return subjects

    def got(url: str, **asked: Any) -> list[str]:
        # The cursor alone keeps the order: a later page need not ask it.
        return pages(
            lambda cursor: user_client.get(
                url,
                params={
                    "limit": 1,
                    **asked,
                    **({"order": "oldest"} if cursor is None else {"cursor": cursor}),
                },
            ).json()
        )

    url = f"{MAIL}/accounts/{work}/messages"
    assert got(url) == ["plan", "lunch", "dinner", "Re: plan"]
    # A conversation stands where its latest message does.
    assert got(url, group="thread") == ["lunch", "dinner", "Re: plan"]
    assert got(f"{VIEWS}/all_inboxes/messages") == ["plan", "lunch", "dinner", "Re: plan"]
    assert got(f"{VIEWS}/all_sent/messages") == ["s1", "s2"]
    search = {"account": work, "subject": "n", "limit": 1, "order": "oldest"}
    assert pages(lambda cursor: _search(user_client, **search, cursor=cursor).json()) == [
        "plan",
        "lunch",
        "dinner",
        "Re: plan",
    ]
    assert user_client.get(url).json()["order"] == "newest"


def test_an_order_asked_where_mail_is_read_live_is_newest_first(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    for account in (work, home):
        ready(db_session, user, account, "INBOX", role="inbox")
    ready(db_session, user, work, "Junk", role="junk", enabled=False, state="pending")
    junk = ready(db_session, user, home, "Spam", role="junk")
    db_session.add_all(
        [
            message(
                junk, user.id, uid, received=DAY + timedelta(hours=uid), subject=f"indexed {uid}"
            )
            for uid in (0, 2)
        ]
    )
    db_session.commit()
    live = _live_reader({Source(work, "Junk"): [(10, DAY + timedelta(hours=1))]})
    plain = SimpleNamespace(
        folders=lambda _: [], capabilities=lambda _: SimpleNamespace(gmail=False)
    )
    _server(monkeypatch, plain, live)
    page = user_client.get(f"{VIEWS}/all_junk/messages", params={"order": "oldest"}).json()
    assert (page["order"], _subjects(page)) == ("newest", ["indexed 2", "live 10", "indexed 0"])


def _views(db_session: Session, user_id: int) -> dict[str, Any]:
    db_session.expire_all()
    rows = db_session.scalars(
        select(SavedView).where(SavedView.user_id == user_id).order_by(SavedView.position)
    )
    return {view.name: view.sources if view.query is None else view.query for view in rows}


def _account(account_id: int, name: str | None, login: str) -> Any:
    return SimpleNamespace(id=account_id, name=name, login=login)


def test_the_views_follow_a_folder_renamed_or_deleted(
    db_session: Session, user: User, admin: User
) -> None:
    accounts = [_account(1, "Work", "w@example.org"), _account(2, None, "h@example.org")]
    for position, (name, sources, query) in enumerate(
        [
            ("Folders", [[1, "INBOX"], [1, "Old"], [1, "Old.Sub"], [1, "Older"], [2, "Old"]], None),
            ("Gone", [[1, "Gone"], [1, "Gone.In"]], None),
            ("By id", None, "is:unread in:Old.Sub account:1"),
            ("By name", None, "account:work in:Old"),
            ("By login", None, "in:Gone account:W@example.org"),
            ("Under", None, "account:1 in:Gone.In IN:Gone.In"),
            ("Beside", None, "account:1 in:Gonely"),
            ("Everywhere", None, "in:Old"),
            ("Every account", None, "in:Old account:*"),
            ("Other account", None, "in:Old account:2"),
            ("Every folder", None, "in:* account:1"),
        ]
    ):
        db_session.add(
            SavedView(user_id=user.id, name=name, sources=sources, query=query, position=position)
        )
    db_session.add(SavedView(user_id=admin.id, name="Theirs", sources=[[1, "Old"]], position=0))
    db_session.commit()

    view_scopes.rename_folder(db_session, user.id, 1, accounts, "Old", "Older.New", ".")
    view_scopes.forget_folder(db_session, user.id, 1, accounts, "Gone", ".")
    assert _views(db_session, user.id) == {
        "Folders": [[1, "INBOX"], [1, "Older.New"], [1, "Older.New.Sub"], [1, "Older"], [2, "Old"]],
        # A view left with no folder stays, listing nothing.
        "Gone": [],
        "By id": "is:unread in:Older.New.Sub account:1",
        "By name": "account:work in:Older.New",
        # A search scoped to the deleted folder alone goes, never widened to INBOX.
        "Beside": "account:1 in:Gonely",
        "Everywhere": "in:Old",
        "Every account": "in:Old account:*",
        "Other account": "in:Old account:2",
        "Every folder": "in:* account:1",
    }
    assert _views(db_session, admin.id) == {"Theirs": [[1, "Old"]]}
    positions = db_session.scalars(
        select(SavedView.position).where(SavedView.user_id == user.id).order_by(SavedView.position)
    )
    assert positions.all() == list(range(9))

    # Renamed onto a folder the view has already, it is listed once; INBOX in any case.
    view = db_session.scalars(select(SavedView).where(SavedView.name == "Folders")).one()
    view.sources = [[1, "INBOX/Lists"], [1, "Lists"], [1, "INBOX"]]
    db_session.commit()
    view_scopes.rename_folder(db_session, user.id, 1, accounts, "Inbox/Lists", "Lists", "/")
    assert _views(db_session, user.id)["Folders"] == [[1, "Lists"], [1, "INBOX"]]


def test_a_name_two_accounts_share_names_neither_on_rename_or_delete(
    db_session: Session, user: User
) -> None:
    accounts = [_account(1, "Shared", "a@example.org"), _account(2, "shared", "b@example.org")]
    for position, query in enumerate(["account:shared in:Old", "account:SHARED in:Gone"]):
        db_session.add(SavedView(user_id=user.id, name=query, query=query, position=position))
    db_session.commit()

    view_scopes.rename_folder(db_session, user.id, 1, accounts, "Old", "New", ".")
    view_scopes.forget_folder(db_session, user.id, 1, accounts, "Gone", ".")
    assert _views(db_session, user.id) == {
        "account:shared in:Old": "account:shared in:Old",
        "account:SHARED in:Gone": "account:SHARED in:Gone",
    }


def test_a_removed_accounts_saved_searches_go(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    _create(user_client, name="Work id", query=f"account:{work} is:unread")
    _create(user_client, name="Every", query="is:flagged")
    _create(user_client, name="Work login", query="account:work@example.org in:Archive")
    _create(user_client, name="Home", query=f"account:{home}")
    _create(user_client, name="Folders", sources=[{"account_id": work, "folder": "INBOX"}])
    assert user_client.delete(f"/api/v1/accounts/{work}").status_code == 204
    views = user_client.get(VIEWS).json()["views"]
    assert [(v["name"], v["position"]) for v in views] == [
        ("Every", 0),
        ("Home", 1),
        ("Folders", 2),
    ]
    assert views[2]["sources"] == []


def test_an_account_number_not_the_users_is_refused(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    mine = added(api_client, new_account("work"))
    for number in (theirs, mine + 100):
        status, body = _create(api_client, name="x", query=f"account:{number} is:unread")
        assert (status, body["detail"]["code"]) == (404, "not_found")
    _, view = _create(api_client, name="Mine", query=f"account:{mine} is:unread")
    changed = api_client.patch(f"{VIEWS}/{view['id']}", json={"query": f"account:{theirs}"})
    assert (changed.status_code, _code(changed)) == (404, "not_found")

    # One saved before, or kept since the account went, is refused when read, not empty.
    stored = db_session.get(SavedView, view["id"])
    assert stored is not None
    stored.query = f"account:{theirs} is:unread"
    db_session.commit()
    refused = api_client.get(f"{VIEWS}/{view['id']}/messages")
    assert (refused.status_code, _code(refused)) == (404, "not_found")


def test_quick_filters_narrow_a_view(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    inbox = ready(db_session, user, work, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="read", flags=["\\Seen"]),
            message(
                inbox,
                user.id,
                2,
                received=DAY + timedelta(hours=1),
                subject="starred",
                flags=["\\Seen", "\\Flagged"],
            ),
            message(
                inbox,
                user.id,
                3,
                received=DAY + timedelta(hours=2),
                subject="attached",
                has_attachments=True,
            ),
        ]
    )
    db_session.commit()
    _, folders = _create(
        user_client, name="Work", sources=[{"account_id": work, "folder": "INBOX"}]
    )
    _, read = _create(user_client, name="Read", query="is:read")

    def subjects(view: object, **only: bool) -> list[str]:
        return _subjects(user_client.get(f"{VIEWS}/{view}/messages", params=only).json())

    assert subjects(folders["id"], unread=True) == ["attached"]
    assert subjects(folders["id"], flagged=True) == ["starred"]
    assert subjects(folders["id"], has_attachment=True) == ["attached"]
    assert subjects("all_inboxes", unread=True, has_attachment=True) == ["attached"]
    # A view's own criteria stand: read mail only, and unread mail only, is nothing.
    assert subjects(read["id"], flagged=True) == ["starred"]
    assert subjects(read["id"], unread=True) == []
    oldest = {"unread": True, "order": "oldest"}
    nothing = user_client.get(f"{VIEWS}/{read['id']}/messages", params=oldest).json()
    assert (nothing["messages"], nothing["order"]) == ([], "oldest")
    grouped = user_client.get(
        f"{VIEWS}/{read['id']}/messages", params={"unread": True, "group": "thread"}
    ).json()
    assert (grouped["messages"], grouped["conversations"]) == ([], [])


def test_a_saved_search_keeps_its_subfolders(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    status, view = _create(user_client, name="Projects", query="in:Projects", subfolders=True)
    assert (status, view["subfolders"]) == (201, True)
    refused = [
        {
            "name": "Folders",
            "sources": [{"account_id": work, "folder": "INBOX"}],
            "subfolders": True,
        },
        {"name": "Everywhere", "query": "in:* is:unread", "subfolders": True},
    ]
    for body in refused:
        response = user_client.post(VIEWS, json=body)
        assert (response.status_code, _code(response)) == (400, "invalid_argument")
    url = f"{VIEWS}/{view['id']}"
    assert user_client.patch(url, json={"subfolders": False}).json()["subfolders"] is False
    assert user_client.patch(url, json={"subfolders": True}).json()["subfolders"] is True
    # Another search, or folders, take the view's choice back.
    assert user_client.patch(url, json={"query": "in:Work"}).json()["subfolders"] is False
    changed = user_client.patch(url, json={"query": "in:Work", "subfolders": True}).json()
    assert changed["subfolders"] is True
    sources = [{"account_id": work, "folder": "INBOX"}]
    assert user_client.patch(url, json={"sources": sources}).json()["subfolders"] is False
    folders = user_client.patch(url, json={"subfolders": True})
    assert (folders.status_code, _code(folders)) == (400, "invalid_argument")
    listed = user_client.get(VIEWS).json()["views"]
    assert [v["subfolders"] for v in listed] == [False]


def test_a_saved_search_reads_its_folders_subfolders_from_the_index(
    db_session: Session, user: User
) -> None:
    work = ready(db_session, user, 1, "Work")
    sub = ready(db_session, user, 1, "Work/Sub")
    ready(db_session, user, 1, "Home")
    listing = [folder("INBOX", role="inbox"), folder("Work"), folder("Work/Sub"), folder("Home")]
    connections: Any = SimpleNamespace(
        folders=lambda _: listing, capabilities=lambda _: SimpleNamespace(gmail=False)
    )
    picked, failures, _ = view_sources(
        db_session, connections, user.id, [Source(1, "Work")], subfolders=True
    )
    assert (sorted(s.folder_id for s in picked), failures) == (sorted([work, sub]), [])
    alone, _, _ = view_sources(db_session, connections, user.id, [Source(1, "Work")])
    assert [s.folder_id for s in alone] == [work]


def test_a_views_folders_each_read_with_their_subfolders(db_session: Session, user: User) -> None:
    """A view keeping folders and a search with ``subfolders``: each folder with its own, an
    account's every folder as it is (its subfolders in already)."""
    work = ready(db_session, user, 1, "Work")
    sub = ready(db_session, user, 1, "Work/Sub")
    home = ready(db_session, user, 1, "Home")
    deep = ready(db_session, user, 1, "Home/Deep")
    ready(db_session, user, 1, "Other")
    every = ready(db_session, user, 2, "INBOX")
    nested = ready(db_session, user, 2, "INBOX/Lists")
    paths = ("Work", "Work/Sub", "Home", "Home/Deep", "Other")
    listing = {
        1: [folder("INBOX", role="inbox"), *(folder(path) for path in paths)],
        2: [folder("INBOX", role="inbox"), folder("INBOX/Lists")],
    }
    connections: Any = SimpleNamespace(
        folders=lambda account: listing[account],
        capabilities=lambda _: SimpleNamespace(gmail=False),
    )
    wanted = [Source(1, "Work"), Source(1, "Home"), Source(2, "*")]
    picked, failures, _ = view_sources(db_session, connections, user.id, wanted, subfolders=True)
    assert (sorted(s.folder_id for s in picked), failures) == (
        sorted([work, sub, home, deep, every, nested]),
        [],
    )


def test_all_mail_with_a_label_reads_all_mail_alone_live(db_session: Session, user: User) -> None:
    every = ready(db_session, user, 1, ALL_MAIL)
    connections: Any = SimpleNamespace(
        folders=lambda _: GMAIL, capabilities=lambda _: SimpleNamespace(gmail=True)
    )
    for both in [
        [Source(1, "Work"), Source(1, ALL_MAIL)],
        [Source(1, ALL_MAIL), Source(1, "Work")],
    ]:
        [merged], _, _ = view_sources(db_session, connections, user.id, both)
        [together] = reads.index_sources(
            db_session, user.id, both, gmail=lambda _: True, listing=lambda _: GMAIL
        ) or [None]
        for source in (merged, together):
            assert (source.folder_id, source.labels, source.live) == (every, None, (ALL_MAIL,))


def test_a_search_in_a_view_reads_only_its_folders_off_the_index_live(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    inbox = ready(db_session, user, work, "INBOX")
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=DAY, subject="older"),
            message(inbox, user.id, 2, received=DAY + timedelta(hours=1), subject="newer"),
        ]
    )
    db_session.commit()
    sources = [{"account_id": work, "folder": "INBOX"}, {"account_id": home, "folder": "Archive"}]
    _, both = _create(user_client, name="Both", sources=sources)

    first = _search(user_client, view=both["id"], unread=True, limit=1).json()
    # The indexed INBOX from the index; only Archive, off it, was read live (and failed).
    failed = [{"account_id": home, "folder": "Archive", "code": "unreachable"}]
    assert (_subjects(first), first["failures"]) == (["newer"], failed)
    rest = _search(user_client, view=both["id"], unread=True, cursor=first["next_cursor"]).json()
    assert (_subjects(rest), rest["next_cursor"], rest["failures"]) == (["older"], None, failed)


def _live_reader(
    held: dict[Source, list[tuple[int, datetime]]], failing: frozenset[Source] = frozenset()
) -> Any:
    """mailroom-core's ``read_page`` over ``held`` (each folder's UIDs and arrivals, highest UID
    first), its cursor the same; the ``failing`` folders fail, carried on by the cursor."""

    def read(
        sources: list[Source], _criteria: Any, *, limit: int, cursor: str | None, **_: Any
    ) -> Page:
        positions = None if cursor is None else decode_live_cursor(cursor)
        failures = [] if cursor is None else cursor_failures(cursor)
        found: list[tuple[datetime, Source, int]] = []
        more: dict[Source, bool] = {}
        for source in sources:
            if positions is None and source in failing:
                failures.append(PageFailure(source.account, source.folder, "unreachable", "x"))
                continue
            at = None
            if positions is not None:
                at = next(
                    (
                        p
                        for p in positions
                        if (p.account, p.folder) == (source.account, source.folder)
                    ),
                    None,
                )
                if at is None:
                    continue
            below = None if at is None or at.before_uid == 0 else at.before_uid
            own = [(uid, when) for uid, when in held[source] if below is None or uid < below]
            more[source] = len(own) > limit
            found += [(when, source, uid) for uid, when in own[:limit]]
        taken = sorted(found, key=lambda each: each[0], reverse=True)[:limit]
        following = []
        for source, beyond in more.items():
            mine = [uid for _, s, uid in taken if s == source]
            left = [uid for _, s, uid in found if s == source and uid not in mine]
            if mine and (left or beyond):
                following.append(Position(source.account, source.folder, "7", min(mine)))
            elif not mine and (left or beyond):
                following.append(Position(source.account, source.folder, "", 0))
        messages = tuple(
            MessageSummary(
                ref=format_ref(MessageRef(source.account, source.folder, 7, uid)),
                account=source.account,
                folder=source.folder,
                uid=uid,
                uid_validity=7,
                date=when,
                received=when,
                sender=(),
                subject=f"live {uid}",
                flags=frozenset(),
                has_attachments=False,
                preview=None,
                size=1,
            )
            for when, source, uid in taken
        )
        following_cursor = encode_live_cursor(following, failures) if following else None
        return Page(messages, following_cursor, tuple(failures))

    return read


def _mixed_pages(
    db_session: Session,
    sessions: sessionmaker[Session],
    user: User,
    live: Any,
    tail: list[Any],
    limit: int,
) -> list[Page]:
    """Every page of INBOX (account 1, from the index) merged with ``tail`` read by ``live``."""
    connections: Any = SimpleNamespace(folders=lambda _: [], capabilities=lambda _: None)
    ctx: Any = SimpleNamespace(session_maker=sessions)
    picked = reads.index_sources(
        db_session, user.id, [Source(1, "INBOX")], gmail=lambda _: False, listing=lambda _: []
    )
    assert picked is not None
    pages: list[Page] = []
    key, cursor, failures = None, None, []
    while len(pages) < 10:
        page = read_service._mixed_page(  # noqa: SLF001
            ctx,
            connections,
            live,
            user.id,
            picked,
            tail,
            None,
            UTC_ZONE,
            limit,
            key=key,
            cursor=cursor,
            failures=failures,
            group=False,
        )
        pages.append(page)
        resumed = decode_cursor(page.next_cursor)
        if resumed is None:
            break
        picked, key, tail, cursor = (
            list(resumed.sources),
            resumed.key,
            list(resumed.tail),
            resumed.live,
        )
        failures = resumed.failures(read_service.HOST_CODES)
    return pages


def _seen(pages: list[Page]) -> list[list[tuple[str, int]]]:
    return [[(m.folder, m.uid) for m in page.messages] for page in pages]


def _inbox_at(db_session: Session, user: User, hours: tuple[int, ...]) -> None:
    inbox = ready(db_session, user, 1, "INBOX")
    db_session.add_all(
        [message(inbox, user.id, uid, received=DAY + timedelta(hours=uid)) for uid in hours]
    )
    db_session.commit()


def _at(*uids_hours: tuple[int, int]) -> list[tuple[int, datetime]]:
    return [(uid, DAY + timedelta(hours=hour)) for uid, hour in uids_hours]


def test_a_mixed_read_merges_the_index_and_the_live_folders_by_date(
    db_session: Session, user: User, sessions: sessionmaker[Session]
) -> None:
    _inbox_at(db_session, user, (0, 2, 4))
    live = _live_reader({Source(1, "Archive"): _at((12, 5), (11, 3), (10, 1))})
    pages = _mixed_pages(db_session, sessions, user, live, [(1, "Archive", None)], 2)
    assert _seen(pages) == [
        [("Archive", 12), ("INBOX", 4)],
        [("Archive", 11), ("INBOX", 2)],
        [("Archive", 10), ("INBOX", 0)],
    ]


def test_a_mixed_read_goes_on_in_several_live_folders_partly_read(
    db_session: Session, user: User, sessions: sessionmaker[Session]
) -> None:
    _inbox_at(db_session, user, (0, 3, 6))
    live = _live_reader(
        {Source(1, "Archive"): _at((12, 5), (11, 2)), Source(1, "Lists"): _at((22, 4), (21, 1))}
    )
    tail = [(1, "Archive", None), (1, "Lists", None)]
    pages = _mixed_pages(db_session, sessions, user, live, tail, 2)
    assert _seen(pages) == [
        [("INBOX", 6), ("Archive", 12)],
        [("Lists", 22), ("INBOX", 3)],
        [("Archive", 11), ("Lists", 21)],
        [("INBOX", 0)],
    ]


def test_a_row_comes_before_a_live_message_that_arrived_at_the_same_time(
    db_session: Session, user: User, sessions: sessionmaker[Session]
) -> None:
    _inbox_at(db_session, user, (2,))
    live = _live_reader({Source(1, "Archive"): _at((10, 2))})
    pages = _mixed_pages(db_session, sessions, user, live, [(1, "Archive", None)], 1)
    assert _seen(pages) == [[("INBOX", 2)], [("Archive", 10)]]


def test_a_live_folder_failing_stays_a_failure_on_every_page(
    db_session: Session, user: User, sessions: sessionmaker[Session]
) -> None:
    _inbox_at(db_session, user, (0, 2, 4))
    broken = Source(1, "Broken")
    # Archive is read whole on the first page (no cursor of mailroom-core's) but only partly
    # shown: the failure must go on in the cursor made in its place.
    live = _live_reader(
        {Source(1, "Archive"): _at((11, 3), (10, 1)), broken: []}, failing=frozenset({broken})
    )
    tail = [(1, "Archive", None), (1, "Broken", None)]
    pages = _mixed_pages(db_session, sessions, user, live, tail, 2)
    assert _seen(pages) == [
        [("INBOX", 4), ("Archive", 11)],
        [("INBOX", 2), ("Archive", 10)],
        [("INBOX", 0)],
    ]
    for page in pages:
        assert [(f.account, f.folder) for f in page.failures] == [(1, "Broken")]


def _forged(*body: Any) -> str:
    text = json.dumps([reads.CURSOR_VERSION, reads.MIXED, *body]).encode()
    return base64.urlsafe_b64encode(text).rstrip(b"=").decode("ascii")


def test_a_forged_mixed_cursor_is_refused(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    ready(db_session, user, work, "INBOX")
    sources = [{"account_id": work, "folder": "INBOX"}, {"account_id": home, "folder": "Archive"}]
    _, view = _create(user_client, name="Both", sources=sources)

    def search(cursor: str) -> tuple[int, str]:
        bound = read_service.bound_cursor(cursor, SearchQuery(unread=True))
        response = _search(user_client, view=view["id"], unread=True, cursor=bound)
        return response.status_code, _code(response)

    for malformed in (
        _forged([], None, [[home, "Archive", "not a day"]], None, None),
        _forged([], None, "tail", None, None),
        _forged([], None, [], None),
    ):
        assert search(malformed) == (400, "invalid_argument")
    # A cursor of folders not of this search's accounts: another account's.
    other = home + work + 100
    assert search(_forged([], None, [[other, "Archive", None]], None, None)) == (
        409,
        "stale_reference",
    )
    theirs = [[other, "INBOX", 1, 1, None, ["INBOX"], []]]
    assert search(_forged(theirs, None, [], None, None)) == (409, "stale_reference")


def test_a_views_gmail_labels_count_a_message_once(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    gmail = added(user_client, new_account("gmail"))
    every = ready(db_session, user, gmail, ALL_MAIL)
    db_session.add_all(
        [
            message(every, user.id, 1, labels=["\\Inbox"]),
            message(every, user.id, 2, labels=["\\Inbox", "Work"]),
            message(every, user.id, 3, labels=["Work"], flags=["\\Seen"]),
            message(every, user.id, 4, labels=["Home"]),
            message(every, user.id, 5, labels=[]),
        ]
    )
    db_session.commit()
    server: Any = SimpleNamespace(
        folders=lambda _: GMAIL, capabilities=lambda _: SimpleNamespace(gmail=True)
    )
    monkeypatch.setattr(read_service, "_call", lambda *args, **_: args[6](server))
    url = f"{MAIL}/accounts/{gmail}/folders/unread"

    def unread(*folders: str) -> Any:
        return user_client.get(url, params={"folder": list(folders)}).json()["unread"]

    assert unread("INBOX", "Work") == 2
    assert unread("Work", "Home") == 2
    assert unread("INBOX", ALL_MAIL) == 4
    # Spam is none of All Mail's: the folders' own counts add up.
    assert unread("INBOX", "[Gmail]/Spam") is None
    off: Any = SimpleNamespace(
        folders=lambda _: GMAIL, capabilities=lambda _: SimpleNamespace(gmail=False)
    )
    monkeypatch.setattr(read_service, "_call", lambda *args, **_: args[6](off))
    assert unread("INBOX", "Work") is None
    assert user_client.get(url).status_code == 422


def test_the_unread_of_folders_is_the_users_own_accounts_only(
    api_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, admin))
    theirs = added(api_client, new_account("admin"))
    api_client.cookies.set(SESSION_COOKIE_NAME, create_session(db_session, user))
    response = api_client.get(
        f"{MAIL}/accounts/{theirs}/folders/unread", params={"folder": ["INBOX"]}
    )
    assert response.status_code == 404


def test_a_search_in_a_view_merges_the_index_with_its_folders_read_live(
    mailbox: Mailbox, db_session: Session, user: User
) -> None:
    create_archive(mailbox)
    inbox = ready(db_session, user, 1, "INBOX")
    at = {day: datetime(2026, 10, day, 9, tzinfo=UTC) for day in range(1, 6)}
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=at[2], subject="indexed 2"),
            message(inbox, user.id, 2, received=at[4], subject="indexed 4"),
        ]
    )
    db_session.commit()
    for day in (1, 3, 5):
        seed(mailbox.server, mailbox.login, "Archive", mime(f"live {day}"), (), at[day])
    sources = [{"account_id": 1, "folder": "INBOX"}, {"account_id": 1, "folder": "Archive"}]
    _, view = _create(mailbox.client, name="Both", sources=sources)

    found: list[list[str]] = []
    cursor = None
    for _ in range(5):
        page = mailbox.search(view=view["id"], unread=True, limit=2, cursor=cursor)
        assert page["failures"] == []
        found.append(_subjects(page))
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert (found, cursor) == (
        [["live 5", "indexed 4"], ["live 3", "indexed 2"], ["live 1"]],
        None,
    )


# The built-in views by folder role.


def _server(monkeypatch: pytest.MonkeyPatch, server: Any, reader: Any = None) -> None:
    """The views' calls on ``server`` (``folders``, ``capabilities``), live reads by ``reader``
    (``_live_reader``'s) when given."""
    monkeypatch.setattr(views_service, "_call", lambda *args, **_: args[6](server))
    if reader is not None:
        monkeypatch.setattr(
            views_service.core, "read_page", lambda _connections, *args, **kw: reader(*args, **kw)
        )


def test_a_view_by_role_reads_that_folder_of_every_account(
    user_client: TestClient, db_session: Session, user: User, admin: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    folders: dict[int, int] = {}
    for account, sent in ((work, "Sent"), (home, "Sent Items")):
        ready(db_session, user, account, "INBOX", role="inbox")
        folders[account] = ready(db_session, user, account, sent, role="sent")
    theirs = ready(db_session, admin, work, "Sent", role="sent")
    db_session.add_all(
        [
            message(folders[work], user.id, 1, received=DAY, subject="w1"),
            message(folders[home], user.id, 1, received=DAY + timedelta(hours=1), subject="h1"),
            message(folders[work], user.id, 2, received=DAY + timedelta(hours=2), subject="w2"),
            message(theirs, admin.id, 3, received=DAY + timedelta(hours=3), subject="theirs"),
        ]
    )
    db_session.commit()

    url = f"{VIEWS}/all_sent/messages"
    # Every account's roles are known (each has its INBOX's): no server is asked.
    first = user_client.get(url, params={"limit": 2}).json()
    assert (_subjects(first), first["failures"], first["not_indexed"]) == (["w2", "h1"], [], [])
    assert first["read_live"] == []
    second = user_client.get(url, params={"limit": 2, "cursor": first["next_cursor"]}).json()
    assert (_subjects(second), second["next_cursor"]) == (["w1"], None)
    # An account without the role has nothing to show: All archive is empty.
    assert _subjects(user_client.get(f"{VIEWS}/all_archive/messages").json()) == []
    # Its cursor is the view's: another view refuses it.
    for other in ("all_drafts", "all_inboxes"):
        refused = user_client.get(
            f"{VIEWS}/{other}/messages", params={"cursor": first["next_cursor"]}
        )
        assert (refused.status_code, _code(refused)) == (400, "invalid_argument")
    inbox_cursor = user_client.get(f"{VIEWS}/all_inboxes/messages", params={"limit": 1}).json()
    assert inbox_cursor["next_cursor"] is None  # no mail in the inboxes
    subfolders = user_client.get(url, params={"subfolders": True})
    assert (subfolders.status_code, _code(subfolders)) == (400, "invalid_argument")
    assert user_client.get(f"{VIEWS}/all_mail/messages").status_code == 422

    # A search in it reads those folders.
    found = _search(user_client, view="all_sent", subject="h").json()
    assert (_subjects(found), found["failures"]) == (["h1"], [])


def test_junk_and_trash_off_the_index_are_read_live(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    for account in (work, home):
        ready(db_session, user, account, "INBOX", role="inbox")
    # Junk is off the index by default: read live, merged by date with home's, indexed.
    ready(db_session, user, work, "Junk", role="junk", enabled=False, state="pending")
    junk = ready(db_session, user, home, "Spam", role="junk")
    db_session.add_all(
        [
            message(
                junk, user.id, uid, received=DAY + timedelta(hours=uid), subject=f"indexed {uid}"
            )
            for uid in (0, 2, 4)
        ]
    )
    db_session.commit()
    live = _live_reader(
        {
            Source(work, "Junk"): [
                (12, DAY + timedelta(hours=5)),
                (11, DAY + timedelta(hours=3)),
                (10, DAY + timedelta(hours=1)),
            ]
        }
    )
    plain = SimpleNamespace(
        folders=lambda _: [], capabilities=lambda _: SimpleNamespace(gmail=False)
    )
    _server(monkeypatch, plain, live)
    url = f"{VIEWS}/all_junk/messages"
    pages: list[list[str]] = []
    first = user_client.get(url, params={"limit": 2}).json()
    assert first["read_live"] == [{"account_id": work, "folder": "Junk", "building": False}]
    assert first["not_indexed"] == []
    cursor = first["next_cursor"]
    pages.append(_subjects(first))
    while cursor is not None:
        page = user_client.get(url, params={"limit": 2, "cursor": cursor}).json()
        assert page["read_live"] == []
        pages.append(_subjects(page))
        cursor = page["next_cursor"]
    assert pages == [
        ["live 12", "indexed 4"],
        ["live 11", "indexed 2"],
        ["live 10", "indexed 0"],
    ]
    # Unread only, as a folder's quick filter: the index's rows and the live ones alike.
    assert user_client.get(url, params={"unread": True}).status_code == 200
    # Switched on and still being built: read live, and said so.
    row = db_session.scalars(select(MailIndexFolder).where(MailIndexFolder.path == "Junk")).one()
    row.enabled = True
    db_session.commit()
    building = user_client.get(url, params={"limit": 2}).json()["read_live"]
    assert building == [{"account_id": work, "folder": "Junk", "building": True}]


def test_a_view_by_role_names_an_account_it_cannot_read(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    ready(db_session, user, work, "INBOX", role="inbox")
    ready(db_session, user, work, "Trash", role="trash", enabled=False, state="pending")
    db_session.commit()
    # Work's Trash is off the index and its server is asked whether it is Gmail's; home's roles
    # are unknown and its server is asked which folder is its Trash: neither can be reached.
    page = user_client.get(f"{VIEWS}/all_trash/messages").json()
    failed = {(f["account_id"], f["folder"], f["code"]) for f in page["failures"]}
    assert failed == {(work, "Trash", "unreachable"), (home, None, "unreachable")}
    assert (page["messages"], page["next_cursor"]) == ([], None)


def test_gmail_archive_is_received_mail_archived_and_sent_its_label(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    gmail = added(user_client, new_account("gmail"))
    every = ready(db_session, user, gmail, ALL_MAIL, role="all")
    spam = ready(db_session, user, gmail, "[Gmail]/Spam", role="junk")
    for uid, labels, subject in (
        (1, ["\\Inbox"], "inbox"),
        (2, [], "kept"),
        (3, ["\\Sent"], "sent"),
        (4, ["\\Inbox", "Work"], "inbox work"),
        (5, ["Work"], "work"),
        (6, ["\\Draft"], "draft"),
        (7, ["Home"], "home"),
    ):
        db_session.add(
            message(
                every,
                user.id,
                uid,
                labels=labels,
                received=DAY + timedelta(hours=uid),
                subject=subject,
            )
        )
    db_session.add(message(spam, user.id, 1, received=DAY, subject="spam"))
    db_session.commit()
    _server(
        monkeypatch,
        SimpleNamespace(
            folders=lambda _: GMAIL, capabilities=lambda _: SimpleNamespace(gmail=True)
        ),
    )

    # All Mail without INBOX, Sent and Drafts: received mail that was archived.
    url = f"{VIEWS}/all_archive/messages"
    archive = user_client.get(url, params={"limit": 2}).json()
    assert (_subjects(archive), archive["not_indexed"]) == (["home", "work"], [])
    assert archive["age_limited"] == []
    rest = user_client.get(url, params={"cursor": archive["next_cursor"]}).json()
    assert _subjects(rest) == ["kept"]
    # Acted on from All Mail itself: the row names no folder of its own.
    assert archive["messages"][0]["listed_folder"] is None
    # A search in it leaves them out too, on every page.
    found = _search(user_client, view="all_archive", unread=True).json()
    assert (_subjects(found), found["failures"]) == (["home", "work", "kept"], [])
    first = _search(user_client, view="all_archive", unread=True, limit=1).json()
    more = _search(user_client, view="all_archive", unread=True, cursor=first["next_cursor"])
    assert _subjects(more.json()) == ["work", "kept"]

    sent = user_client.get(f"{VIEWS}/all_sent/messages").json()
    assert _subjects(sent) == ["sent"]
    assert sent["messages"][0]["listed_folder"] == "[Gmail]/Sent Mail"
    # Spam, once switched on, is indexed on its own.
    assert _subjects(user_client.get(f"{VIEWS}/all_junk/messages").json()) == ["spam"]

    # Under an age limit, All Mail's older mail is not read live: it is named as left out.
    row = db_session.get(MailIndexFolder, every)
    assert row is not None
    row.oldest_indexed = DAY.date()
    db_session.commit()
    limited = user_client.get(url).json()
    assert _subjects(limited) == ["home", "work", "kept"]
    assert limited["age_limited"] == [{"account_id": gmail, "folder": ALL_MAIL}]
    assert limited["read_live"] == []

    # All Mail off the index: All archive cannot be read live (it would be INBOX's too), nor
    # searched.
    row.state = "pending"
    db_session.commit()
    left = user_client.get(url).json()
    assert (left["messages"], left["read_live"]) == ([], [])
    assert left["not_indexed"] == [{"account_id": gmail, "folder": ALL_MAIL}]
    nothing = _search(user_client, view="all_archive", unread=True).json()
    assert (nothing["messages"], nothing["failures"]) == ([], [])


def test_a_role_views_cursor_reads_only_that_roles_folders(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = added(user_client, new_account("work"))
    ready(db_session, user, work, "INBOX", role="inbox")
    ready(db_session, user, work, "Junk", role="junk", enabled=False, state="pending")
    ready(db_session, user, work, "Secret", enabled=False, state="pending")
    live = _live_reader(
        {
            Source(work, "Junk"): _at((12, 5), (11, 3)),
            Source(work, "Secret"): _at((22, 4)),
        }
    )
    plain = SimpleNamespace(
        folders=lambda _: [], capabilities=lambda _: SimpleNamespace(gmail=False)
    )
    _server(monkeypatch, plain, live)
    url = f"{VIEWS}/all_junk/messages"
    first = user_client.get(url, params={"limit": 1}).json()
    resumed = decode_cursor(first["next_cursor"])
    assert resumed is not None
    assert resumed.tail == ((work, "Junk", None),)
    forged = replace(resumed, tail=((work, "Secret", None),)).encode()
    refused = user_client.get(url, params={"cursor": forged})
    assert (refused.status_code, _code(refused)) == (400, "invalid_argument")
    assert _subjects(user_client.get(url, params={"cursor": first["next_cursor"]}).json()) == [
        "live 11"
    ]
    # Nor does a folder's list or a search take a view's cursor.
    taken = _search(user_client, view="all_junk", unread=True, cursor=first["next_cursor"])
    assert (taken.status_code, _code(taken)) == (400, "invalid_argument")


def test_a_gmail_role_view_lists_the_folders_once(
    user_client: TestClient, db_session: Session, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    gmail = added(user_client, new_account("gmail"))
    every = ready(db_session, user, gmail, ALL_MAIL, role="all")
    db_session.add(message(every, user.id, 1, labels=["\\Sent"], subject="sent"))
    db_session.commit()
    listed: list[int] = []

    def folders(account: int) -> Any:
        listed.append(account)
        return GMAIL

    _server(
        monkeypatch,
        SimpleNamespace(folders=folders, capabilities=lambda _: SimpleNamespace(gmail=True)),
    )
    assert _subjects(user_client.get(f"{VIEWS}/all_sent/messages").json()) == ["sent"]
    assert listed == [gmail]
