"""Tagging mail (``docs/requirements/tags.md``) on a real Dovecot, which keeps keywords: a tag
put on and taken off by its keyword, read back, on each row and in a message's answer, found by
``tag:``, and put on every message a search matches."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from mailroom.mail import connections, tags
from mailroom_core.testing import folder_contents, mime
from tests.test_api_mail import MAIL, Mailbox, detail
from tests.test_api_mail import mailbox as mailbox  # the fixture
from tests.test_api_tags import created

if TYPE_CHECKING:
    from collections.abc import Callable

    from fastapi import FastAPI
    from sqlalchemy.engine import Connection
    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.models import AuditRecord, User
    from mailroom_core.mail import Tag


@pytest.fixture(autouse=True)
def _tags_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The app's own sessions, and the user's tags as the connections look them up, on a
    connection, but the test's own: the tags are in its transaction."""
    monkeypatch.setattr(application.state, "session_maker", sessions)

    def core_tags(_connection: Connection, user_id: int) -> list[Tag]:
        with sessions() as db:
            return tags.core_tags(db.connection(), user_id)

    monkeypatch.setattr(connections, "core_tags", core_tags)


def keywords(mailbox: Mailbox) -> list[set[str]]:
    return [
        {flag for flag in message.flags if not flag.startswith("\\")}
        for message in folder_contents(mailbox.server, mailbox.login, "INBOX")
    ]


def tagged(mailbox: Mailbox, **body: Any) -> Any:
    return mailbox.organize("tag", **body)


def test_a_tag_is_kept_as_its_keyword_and_read_back(mailbox: Mailbox) -> None:
    work = created(mailbox.client, "Work")
    trip = created(mailbox.client, "Città")  # a generated keyword
    mailbox.seed(mime("plans"))
    [ref] = mailbox.refs()

    [group] = tagged(mailbox, refs=[ref], add=[trip["id"], work["id"]])
    assert (group["ok"], group["count"]) == (True, 1)
    assert group["flags"] == [
        {
            "ref": ref,
            "seen": False,
            "flagged": False,
            "handled": False,
            "tags": [work["id"], trip["id"]],
        }
    ]
    assert keywords(mailbox) == [{work["keyword"], trip["keyword"]}]
    [row] = mailbox.get("/accounts/1/messages", folder="INBOX")["messages"]
    assert row["tags"] == [work["id"], trip["id"]]
    assert mailbox.get(f"/messages/{ref}")["tags"] == [work["id"], trip["id"]]

    [group] = tagged(mailbox, refs=[ref], remove=[work["id"]])
    assert group["flags"][0]["tags"] == [trip["id"]]
    assert keywords(mailbox) == [{trip["keyword"]}]


def test_a_search_finds_messages_by_tag_name(mailbox: Mailbox) -> None:
    work = created(mailbox.client, "Next trip")
    mailbox.seed(mime("tagged"))
    mailbox.seed(mime("plain"))
    tagged_ref = next(
        row["ref"]
        for row in mailbox.get("/accounts/1/messages", folder="INBOX")["messages"]
        if row["subject"] == "tagged"
    )
    tagged(mailbox, refs=[tagged_ref], add=[work["id"]])

    def subjects(query: str) -> list[str]:
        page = mailbox.search(account=1, folder="INBOX", query=query)
        return [row["subject"] for row in page["messages"]]

    assert subjects('tag:"next TRIP"') == ["tagged"]
    assert subjects('-tag:"Next trip"') == ["plain"]
    refused = mailbox.client.post(f"{MAIL}/search", json={"query": "tag:Home"})
    assert detail(refused) == (400, "unknown_tag")


def test_every_message_a_search_matches_is_tagged(mailbox: Mailbox) -> None:
    work = created(mailbox.client, "Work")
    for subject in ("one", "two"):
        mailbox.seed(mime(subject))
    action = {"kind": "tag", "add": [work["id"]], "remove": []}
    scope = {"account": 1, "folder": "INBOX"}
    counted = mailbox.client.post(f"{MAIL}/messages/count", json={**scope, "action": action})
    assert counted.json()["total"] == 2
    done = mailbox.client.post(
        f"{MAIL}/messages/bulk", json={**scope, "action": action, "expected": 2}
    )
    assert done.status_code == 200, done.text
    assert (done.json()["done"], done.json()["remaining"]) == (2, 0)
    assert keywords(mailbox) == [{"work"}, {"work"}]
    again = mailbox.client.post(f"{MAIL}/messages/count", json={**scope, "action": action})
    assert again.json()["total"] == 0  # nothing left to tag


def test_tagging_is_audited_and_a_tag_not_the_users_refused(
    mailbox: Mailbox, audited: Callable[[int], list[AuditRecord]], user: User
) -> None:
    work = created(mailbox.client, "Work")
    mailbox.seed(mime("plans"))
    [ref] = mailbox.refs()
    tagged(mailbox, refs=[ref], add=[work["id"]])
    tagged(mailbox, refs=[ref], remove=[work["id"]])
    records = audited(user.id)
    assert [(r.action, r.result) for r in records] == [("tag", "ok"), ("tag", "ok")]
    assert records[0].detail["tags_added"] == [work["keyword"]]
    assert records[1].detail["tags_removed"] == [work["keyword"]]

    refused = mailbox.client.post(f"{MAIL}/messages/tag", json={"refs": [ref], "add": [999]})
    assert detail(refused) == (404, "tag_not_found")
    scope = {"account": 1, "folder": "INBOX"}
    action = {"kind": "tag", "add": [999], "remove": []}
    for path, extra in (("count", {}), ("bulk", {"expected": 1})):
        answer = mailbox.client.post(
            f"{MAIL}/messages/{path}", json={**scope, "action": action, **extra}
        )
        assert detail(answer) == (404, "tag_not_found")
        searched = {**scope, "query": "tag:Home", **extra}
        if path == "bulk":
            searched["action"] = {"kind": "tag", "add": [work["id"]], "remove": []}
        answer = mailbox.client.post(f"{MAIL}/messages/{path}", json=searched)
        assert detail(answer) == (400, "unknown_tag")
    assert keywords(mailbox) == [set()]
    assert len(audited(user.id)) == 2
