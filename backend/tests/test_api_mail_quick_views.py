"""Quick views (``docs/requirements/mail-client.md``, *Quick views*): creating, changing, ordering
and deleting them, only the user's own; the lists each is offered above or the default of, which
follow their folders, views and accounts; and the lists, searches, views, counts and bulk actions
read with one."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

import pytest

from mailroom.mail import filter_lines, quick_views
from mailroom.models import MailIndexMessage
from mailroom_core.mail import AllOf, Negated, SearchQuery, SearchTerm
from mailroom_core.testing import folder_contents, mime
from tests.test_api_accounts import added, new_account
from tests.test_api_mail import MAIL, Mailbox
from tests.test_api_mail import mailbox as mailbox  # the fixture
from tests.test_mail_index_reads import ready
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User

URL = f"{MAIL}/quick-views"
DAY = datetime(2026, 11, 20, tzinfo=UTC)
INBOXES = {"account_id": None, "folder": None, "view": "all_inboxes"}


@pytest.fixture(autouse=True)
def _index_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "session_maker", sessions)


def at(account: int, folder: str) -> dict[str, Any]:
    return {"account_id": account, "folder": folder, "view": None}


def of_view(view: int) -> dict[str, Any]:
    return {"account_id": None, "folder": None, "view": view}


def created(client: TestClient, name: str, **body: Any) -> dict[str, Any]:
    response = client.post(URL, json={"name": name, **body})
    assert response.status_code == 201, response.text
    answer: dict[str, Any] = response.json()
    return answer


def listed(client: TestClient) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = client.get(URL).json()["quick_views"]
    return rows


def refusal(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def defaults(client: TestClient) -> dict[str, list[dict[str, Any]]]:
    return {row["name"]: row["default_in"] for row in listed(client)}


def saved_view(client: TestClient, account: int, folder: str = "INBOX") -> int:
    body = {"name": folder, "sources": [{"account_id": account, "folder": folder}]}
    view: int = client.post(f"{MAIL}/views", json=body).json()["id"]
    return view


def test_signed_out_browsers_are_refused(api_client: TestClient) -> None:
    assert api_client.get(URL).status_code == 401


def test_a_user_keeps_changes_orders_and_deletes_quick_views(user_client: TestClient) -> None:
    assert listed(user_client) == []
    foobar = created(
        user_client,
        " foobar ",
        query=" from:foo@bar.org ",
        order="oldest",
        hidden=["handled", "sender"],
    )
    assert foobar == {
        "id": foobar["id"],
        "name": "foobar",
        "query": "from:foo@bar.org",
        "order": "oldest",
        "hidden": ["sender", "handled"],
        "places": None,
        "default_in": [],
    }
    todo = created(user_client, "To do", query="-is:handled", hidden=[])
    last = created(user_client, "Compact", query="", hidden=["preview"])
    assert (last["query"], last["order"]) == (None, "newest")

    changed = user_client.patch(f"{URL}/{todo['id']}", json={"name": "Open", "order": "oldest"})
    assert changed.json() == {**todo, "name": "Open", "order": "oldest"}
    changed = user_client.patch(f"{URL}/{todo['id']}", json={"query": None, "hidden": ["date"]})
    assert (changed.json()["query"], changed.json()["hidden"]) == (None, ["date"])
    # The same name again is its own.
    assert user_client.patch(f"{URL}/{todo['id']}", json={"name": "Open"}).status_code == 200

    order = [last["id"], foobar["id"], todo["id"]]
    moved = user_client.put(f"{URL}/order", json={"quick_view_ids": order}).json()["quick_views"]
    assert [row["id"] for row in moved] == order
    assert user_client.delete(f"{URL}/{foobar['id']}").status_code == 204
    assert [row["name"] for row in listed(user_client)] == ["Compact", "Open"]
    short = user_client.put(f"{URL}/order", json={"quick_view_ids": [todo["id"]]})
    assert refusal(short) == (400, "invalid_order")


def test_what_a_quick_view_cannot_be_is_refused(
    user_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = added(user_client, new_account("work"))
    kept = created(user_client, "One")
    other = created(user_client, "Two")
    for line in ("in:Work is:unread", "account:work is:unread", "hello", "since:never"):
        refused = user_client.post(URL, json={"name": "x", "query": line})
        assert refusal(refused) == (400, "invalid_argument"), line
    assert refusal(user_client.post(URL, json={"name": " "})) == (400, "invalid_argument")
    assert refusal(user_client.post(URL, json={"name": "One"})) == (409, "quick_view_name_taken")
    renamed = user_client.patch(f"{URL}/{other['id']}", json={"name": "One"})
    assert refusal(renamed) == (409, "quick_view_name_taken")
    for body in (
        {"hidden": ["subject"]},
        {"order": "sender"},
        {"places": []},
        {"places": [{"account_id": work}]},
        {"places": [{"view": "all_inboxes", "account_id": work, "folder": "INBOX"}]},
        {"places": [{"view": "everything"}]},
    ):
        assert user_client.post(URL, json={"name": "x", **body}).status_code == 422, body
    for place, code in (
        ({"account_id": work + 1, "folder": "INBOX"}, "not_found"),
        ({"view": 999}, "view_not_found"),
    ):
        refused = user_client.post(URL, json={"name": "x", "places": [place]})
        assert refusal(refused) == (404, code)
        body = {"place": place, "quick_view_id": kept["id"]}
        assert refusal(user_client.put(f"{URL}/default", json=body)) == (404, code)
    monkeypatch.setattr(quick_views, "MAX_QUICK_VIEWS", 2)
    assert refusal(user_client.post(URL, json={"name": "x"})) == (400, "too_many_quick_views")
    assert [row["name"] for row in listed(user_client)] == ["One", "Two"]


def test_a_limited_quick_view_takes_no_default_past_its_lists(
    user_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    work = added(user_client, new_account("work"))
    monkeypatch.setattr(quick_views, "MAX_PLACES", 1)
    limited = created(user_client, "Limited", places=[at(work, "INBOX")])
    anywhere = created(user_client, "Anywhere")

    def default(place: dict[str, Any], quick_view: dict[str, Any]) -> Any:
        body = {"place": place, "quick_view_id": quick_view["id"]}
        return user_client.put(f"{URL}/default", json=body)

    assert default(at(work, "INBOX"), limited).status_code == 200
    assert refusal(default(at(work, "Archive"), limited)) == (400, "too_many_places")
    assert default(at(work, "Archive"), anywhere).status_code == 200
    assert default(at(work, "Sent"), anywhere).status_code == 200


def test_quick_views_are_the_users_own(
    user_client: TestClient, db_session: Session, admin: User
) -> None:
    work = added(user_client, new_account("work"))
    theirs = quick_views.create(db_session, admin.id, [], "Theirs").quick_view.id
    assert listed(user_client) == []
    created(user_client, "Theirs")
    for response in (
        user_client.patch(f"{URL}/{theirs}", json={"name": "Mine"}),
        user_client.delete(f"{URL}/{theirs}"),
        user_client.put(f"{URL}/default", json={"place": INBOXES, "quick_view_id": theirs}),
        user_client.get(f"{MAIL}/accounts/{work}/messages", params={"quick_view": theirs}),
        user_client.get(f"{MAIL}/views/all_inboxes/messages", params={"quick_view": theirs}),
        user_client.post(f"{MAIL}/search", json={"account": work, "quick_view": theirs}),
        user_client.get(f"{MAIL}/views/all_inboxes/quick-views/{theirs}/left-out"),
    ):
        assert refusal(response) == (404, "quick_view_not_found")


def test_a_quick_view_is_offered_above_chosen_lists_and_a_lists_default(
    user_client: TestClient,
) -> None:
    work = added(user_client, new_account("work"))
    view = saved_view(user_client, work)
    inbox = {"place": at(work, "inbox"), "on": True}
    todo = created(
        user_client, "To do", places=[at(work, "inbox"), of_view(view)], default_here=inbox
    )
    assert todo["places"] == [at(work, "INBOX"), of_view(view)]
    assert todo["default_in"] == [at(work, "INBOX")]
    everywhere = created(user_client, "Everywhere", default_here={"place": INBOXES})
    assert (everywhere["places"], everywhere["default_in"]) == (None, [INBOXES])

    def choose(place: dict[str, Any], quick_view: int | None) -> None:
        body = {"place": place, "quick_view_id": quick_view}
        assert user_client.put(f"{URL}/default", json=body).status_code == 200

    # A list has one default, the last chosen; being its default, a quick view is offered there.
    choose(at(work, "INBOX"), everywhere["id"])
    choose(INBOXES, todo["id"])
    assert defaults(user_client) == {"To do": [INBOXES], "Everywhere": [at(work, "INBOX")]}
    [row, _] = listed(user_client)
    assert row["places"] == [at(work, "INBOX"), of_view(view), INBOXES]
    choose(INBOXES, None)
    [row, _] = listed(user_client)
    assert (row["places"], row["default_in"]) == (
        [at(work, "INBOX"), of_view(view), INBOXES],
        [],
    )

    # Limited to other lists, it is no default where it is no longer offered.
    limited = user_client.patch(
        f"{URL}/{everywhere['id']}", json={"places": [at(work, "Work")]}
    ).json()
    assert (limited["places"], limited["default_in"]) == ([at(work, "Work")], [])
    here = {"place": at(work, "Work")}
    url = f"{URL}/{everywhere['id']}"
    on = user_client.patch(url, json={"default_here": here}).json()
    assert on["default_in"] == [at(work, "Work")]
    # Off elsewhere changes nothing.
    elsewhere = {"place": at(work, "INBOX"), "on": False}
    assert user_client.patch(url, json={"default_here": elsewhere}).json() == on
    off = user_client.patch(url, json={"places": None, "default_here": {**here, "on": False}})
    assert (off.json()["places"], off.json()["default_in"]) == (None, [])


def test_the_lists_follow_their_folders_views_and_accounts(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    work = added(user_client, new_account("work"))
    home = added(user_client, new_account("home"))
    view = saved_view(user_client, work)
    created(user_client, "Old", places=[at(work, "Old")], default_here={"place": at(work, "Old")})
    created(user_client, "Under", places=[at(work, "Old/Deep"), at(home, "Old")])
    created(user_client, "New", places=[at(work, "New")])
    created(user_client, "Viewed", places=[of_view(view)])
    created(user_client, "All", default_here={"place": of_view(view)})

    def places() -> dict[str, Any]:
        db_session.expire_all()
        return {row["name"]: row["places"] for row in listed(user_client)}

    # One kept for a folder of the new name, gone unseen, gives way, and goes with it.
    quick_views.rename_folder(db_session, user.id, work, "Old", "New", "/")
    db_session.commit()
    assert places() == {
        "Old": [at(work, "New")],
        "Under": [at(work, "New/Deep"), at(home, "Old")],
        "Viewed": [of_view(view)],
        "All": None,
    }
    assert defaults(user_client)["Old"] == [at(work, "New")]

    assert user_client.delete(f"{MAIL}/views/{view}").status_code == 204
    assert list(places()) == ["Old", "Under", "All"]
    assert defaults(user_client)["All"] == []

    quick_views.forget_folder(db_session, user.id, work, "New", "/")
    db_session.commit()
    assert places() == {"Under": [at(home, "Old")], "All": None}
    assert user_client.delete(f"/api/v1/accounts/{home}").status_code == 204
    assert places() == {"All": None}


@pytest.fixture
def inbox(user_client: TestClient, db_session: Session, user: User) -> int:
    """An account with an indexed INBOX: plan, lunch (Ann's, read), done (Handled), dinner."""
    work = added(user_client, new_account("work"))
    folder = ready(db_session, user, work, "INBOX", role="inbox")
    db_session.add_all(
        [
            message(folder, user.id, 1, received=DAY, subject="plan", flags=[]),
            message(
                folder,
                user.id,
                2,
                received=DAY + timedelta(hours=1),
                subject="lunch",
                flags=["\\Seen"],
            ),
            message(
                folder, user.id, 3, received=DAY + timedelta(hours=2), subject="done", flags=[]
            ),
            message(
                folder, user.id, 4, received=DAY + timedelta(hours=3), subject="dinner", flags=[]
            ),
        ]
    )
    db_session.commit()
    return work


def test_lists_searches_and_views_are_read_with_a_quick_view(
    user_client: TestClient, inbox: int
) -> None:
    view = saved_view(user_client, inbox)
    chosen = created(user_client, "Unread", query="is:unread -subject:done", order="oldest")["id"]
    plain = created(user_client, "Oldest", order="oldest")["id"]
    folder = f"{MAIL}/accounts/{inbox}/messages"

    def subjects(response: Any) -> list[str]:
        assert response.status_code == 200, response.text
        return [m["subject"] for m in response.json()["messages"]]

    for url in (folder, f"{MAIL}/views/{view}/messages", f"{MAIL}/views/all_inboxes/messages"):
        page = user_client.get(url, params={"quick_view": chosen})
        assert (subjects(page), page.json()["order"]) == (["plan", "dinner"], "oldest")
        whole = user_client.get(url, params={"quick_view": plain})
        assert subjects(whole) == ["plan", "lunch", "done", "dinner"]
        newest = user_client.get(url, params={"quick_view": chosen, "order": "newest"})
        assert subjects(newest) == ["dinner", "plan"]
        first = user_client.get(url, params={"quick_view": chosen, "limit": 1}).json()
        rest = {"quick_view": chosen, "cursor": first["next_cursor"]}
        assert subjects(user_client.get(url, params=rest)) == ["dinner"]

    scopes: list[dict[str, Any]] = [
        {"account": inbox},
        {"view": view},
        {"view": "all_inboxes"},
        {"sources": [{"account_id": inbox, "folder": "INBOX"}]},
        {"account": "*"},
    ]
    for scope in scopes:
        body = {**scope, "query": "subject:n", "quick_view": chosen}
        found = user_client.post(f"{MAIL}/search", json=body)
        assert (subjects(found), found.json()["order"]) == (["plan", "dinner"], "oldest"), scope
        # What the filter leaves out is found by no criterion, without a conflict.
        read = user_client.post(f"{MAIL}/search", json={**body, "query": "is:read"})
        assert subjects(read) == []

    for left in (
        f"{MAIL}/accounts/{inbox}/quick-views/{{}}/left-out?folder=INBOX",
        f"{MAIL}/views/{view}/quick-views/{{}}/left-out",
        f"{MAIL}/views/all_inboxes/quick-views/{{}}/left-out",
    ):
        assert user_client.get(left.format(plain)).json() == {"left_out": 0}
    for left in (
        f"{MAIL}/views/{view}/quick-views/{chosen}/left-out",
        f"{MAIL}/views/all_inboxes/quick-views/{chosen}/left-out",
    ):
        assert user_client.get(left).json() == {"left_out": 2}


def test_a_folder_read_live_counts_and_bulk_actions_take_a_quick_view(mailbox: Mailbox) -> None:
    mailbox.seed(mime("keep"))
    mailbox.seed(mime("leave"), flags=("\\Seen",))
    chosen = created(mailbox.client, "Unread", query="is:unread", order="oldest")["id"]
    page = mailbox.get("/accounts/1/messages", folder="INBOX", quick_view=chosen)
    assert [m["subject"] for m in page["messages"]] == ["keep"]
    assert page["order"] == "newest"
    left = mailbox.get(f"/accounts/1/quick-views/{chosen}/left-out", folder="INBOX")
    assert left == {"left_out": 1}
    matching = {"account": 1, "folder": "INBOX", "quick_view": chosen}
    counted = mailbox.client.post(f"{MAIL}/messages/count", json=matching)
    assert counted.json()["total"] == 1
    # Changed elsewhere since the list was read: nothing is done to mail it never showed.
    flag = {"action": {"kind": "flag", "flagged": True}, "expected": 1}
    for read_with in ("is:read", None):
        body = {**matching, "quick_view_query": read_with}
        counted = mailbox.client.post(f"{MAIL}/messages/count", json=body)
        assert refusal(counted) == (409, "quick_view_changed")
        acted = mailbox.client.post(f"{MAIL}/messages/bulk", json={**body, **flag})
        assert refusal(acted) == (409, "quick_view_changed")
    acted = mailbox.client.post(
        f"{MAIL}/messages/bulk",
        json={**matching, "quick_view_query": "is:unread", **flag},
    )
    assert acted.json()["done"] == 1, acted.text
    flagged = {
        m.subject: "\\Flagged" in m.flags
        for m in folder_contents(mailbox.server, mailbox.login, "INBOX")
    }
    assert flagged == {"keep": True, "leave": False}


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


def test_a_filter_without_attachments_is_the_indexs_to_answer(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    """``-has:attachment``: the index answers it, never asking the server (the test has none) for
    criteria it could not say."""
    work = added(user_client, new_account("work"))
    inbox = ready(db_session, user, work, "INBOX")
    db_session.add_all(
        message(inbox, user.id, uid, received=DAY + timedelta(hours=uid), subject=subject)
        for uid, subject in ((1, "plan"), (2, "lunch"))
    )
    db_session.commit()
    db_session.query(MailIndexMessage).filter_by(uid=2).update({"has_attachments": True})
    db_session.commit()
    plain = created(user_client, "Plain", query="-has:attachment")["id"]
    page = user_client.get(
        f"{MAIL}/accounts/{work}/messages", params={"folder": "INBOX", "quick_view": plain}
    )
    assert page.status_code == 200, page.text
    assert [row["subject"] for row in page.json()["messages"]] == ["plan"]
