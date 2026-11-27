"""Searches with OR, negation and groups (``docs/requirements/mail-client.md``, *Search syntax*):
the index's WHERE built from the tree, the live tail's days in it, the REST body's ``query``, a
cursor bound to its search, a saved search's line read as it was saved, and the MCP tool."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, cast

import pytest

from mailroom.filters.drafts import search_draft
from mailroom.mail import service
from mailroom.mail.index import reads
from mailroom.mail.search_syntax import SearchSyntaxError, combined, parse_search
from mailroom.mail.service import read as read_service
from mailroom.models import MailIndexMessage
from mailroom_core import mail as core
from mailroom_core.config import TimeZoneName
from mailroom_core.mail import (
    TO_SORT,
    AllOf,
    AnyOf,
    HandledMark,
    MessageRef,
    Negated,
    SearchQuery,
    SearchTerm,
    Source,
    format_ref,
)
from mailroom_core.render import Address
from tests.test_api_accounts import added, new_account
from tests.test_api_mail_views import _at, _inbox_at, _live_reader
from tests.test_mail_index_reads import DAY, UTC_ZONE, ready, unasked
from tests.test_mail_index_rows import message

if TYPE_CHECKING:
    from fastapi import FastAPI
    from sqlalchemy.orm import Session, sessionmaker
    from starlette.testclient import TestClient

    from mailroom.models import User
    from mailroom_core.mail import SearchCondition

MAIL = "/api/v1/mail"


@pytest.fixture(autouse=True)
def _index_in_the_test(
    application: FastAPI, sessions: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(application.state, "session_maker", sessions)


def _either(*terms: SearchCondition) -> AnyOf:
    return AnyOf(tuple(terms))


def test_the_index_reads_a_tree_of_criteria(db_session: Session, user: User) -> None:
    inbox = ready(db_session, user, 1, "INBOX")
    at = DAY + timedelta(hours=9)
    db_session.add_all(
        [
            message(inbox, user.id, 1, received=at, sender_text="Ada ada@x", flags=["\\Seen"]),
            message(inbox, user.id, 2, received=at, sender_text="Bob bob@x", subject="Lunch"),
            message(
                inbox,
                user.id,
                3,
                received=at,
                to_text="Carol carol@x",
                keywords=[TO_SORT],
                has_attachments=True,
                flags=["\\Seen", "\\Flagged"],
            ),
            message(inbox, user.id, 4, received=DAY - timedelta(days=2), sender_text="Dan dan@x"),
        ]
    )
    db_session.commit()
    sources = reads.index_sources(
        db_session, user.id, [Source(1, "INBOX")], gmail=unasked, listing=unasked
    )
    assert sources is not None

    def uids(where: SearchCondition, **fields: Any) -> list[int]:
        query = SearchQuery(where=where, **fields)
        found = reads.read_rows(db_session, user.id, sources, query, zone=UTC_ZONE, limit=10)
        return sorted(summary.uid for summary, _ in found)

    ada_or_bob = _either(SearchTerm("sender", "ada"), SearchTerm("sender", "BOB"))
    assert uids(ada_or_bob) == [1, 2]
    assert uids(Negated(ada_or_bob)) == [3, 4]
    assert uids(ada_or_bob, unread=True) == [2]
    assert uids(_either(SearchTerm("to", "carol"), SearchTerm("subject", "lunch"))) == [2, 3]
    assert uids(Negated(SearchTerm("has_attachment", True))) == [1, 2, 4]
    assert uids(AllOf((SearchTerm("flagged", True), SearchTerm("unread", False)))) == [3]
    assert uids(_either(SearchTerm("before", DAY.date()), SearchTerm("sender", "ada"))) == [1, 4]
    assert uids(Negated(SearchTerm("since", DAY.date()))) == [4]
    # Handled in each source's own mark: here the star, then a keyword.
    assert uids(_either(SearchTerm("handled", True), SearchTerm("sender", "dan"))) == [3, 4]
    sources = [replace(s, handled=HandledMark("keyword", TO_SORT)) for s in sources]
    assert uids(Negated(SearchTerm("handled", True))) == [1, 2, 4]
    assert uids(_either(SearchTerm("handled", True), SearchTerm("sender", "ada"))) == [1, 3]


def _arrived(at: Any, **changes: Any) -> core.MessageSummary:
    summary = core.MessageSummary(
        ref=format_ref(MessageRef(1, "INBOX", 7, 1)),
        account=1,
        folder="INBOX",
        uid=1,
        uid_validity=7,
        date=at,
        received=at,
        sender=(Address("Ada", "ada@example.org"),),
        subject="Report",
        flags=frozenset(),
        has_attachments=False,
        preview=None,
        size=1,
    )
    return replace(summary, **changes)


def test_the_live_tail_widens_and_checks_the_days_of_a_tree() -> None:
    """The tail asks the server a day more on the side each day term widens (the other way
    under a negation) and keeps what the user's days and the summary say a group matches; a
    group that turns on a header (From, To, the subject) is kept, as the server matched it."""
    day = DAY.date()
    tree = AllOf(
        (
            _either(SearchTerm("since", day), SearchTerm("sender", "bob")),
            Negated(SearchTerm("before", day)),
            Negated(SearchTerm("since", day + timedelta(days=5))),
        )
    )
    widened = reads.tail_query(SearchQuery(where=tree))
    assert widened is not None
    assert widened.where == AllOf(
        (
            _either(SearchTerm("since", day - timedelta(days=1)), SearchTerm("sender", "bob")),
            Negated(SearchTerm("before", day - timedelta(days=1))),
            Negated(SearchTerm("since", day + timedelta(days=6))),
        )
    )
    berlin = TimeZoneName("Europe/Berlin")
    evening = _arrived(DAY - timedelta(minutes=30))  # 00:30 in Berlin, the 20th
    earlier = _arrived(DAY - timedelta(minutes=90))  # 23:30 in Berlin, the 19th
    after = SearchQuery(where=_either(SearchTerm("since", day), SearchTerm("sender", "bob")))
    assert reads.in_days(evening, after, berlin)
    # From, To and the subject are the server's to match: a day OR'd with one never drops.
    assert reads.in_days(earlier, after, berlin)
    from_ada = replace(earlier, sender=(Address("Ada", "ada@example.org"),))
    assert reads.in_days(from_ada, after, berlin)
    titled = SearchQuery(where=_either(SearchTerm("since", day), SearchTerm("subject", "x")))
    assert reads.in_days(earlier, titled, berlin)
    # Unknown under a negation stays unknown; an AND false on a day drops whatever the header.
    not_ada = SearchQuery(
        where=Negated(_either(SearchTerm("since", day), SearchTerm("sender", "a")))
    )
    assert reads.in_days(earlier, not_ada, berlin)
    both = SearchQuery(where=AllOf((SearchTerm("since", day), SearchTerm("sender", "bob"))))
    assert not reads.in_days(earlier, both, berlin)
    to_carol = SearchQuery(where=_either(SearchTerm("since", day), SearchTerm("to", "carol")))
    assert reads.in_days(earlier, to_carol, berlin)
    not_before = SearchQuery(where=Negated(SearchTerm("before", day)))
    assert (
        reads.in_days(evening, not_before, berlin),
        reads.in_days(earlier, not_before, berlin),
    ) == (
        True,
        False,
    )
    # A group without a day is the server's to match.
    assert reads.in_days(earlier, SearchQuery(where=Negated(SearchTerm("sender", "ada"))), berlin)
    flagged = _either(SearchTerm("since", day), SearchTerm("flagged", True))
    starred = replace(earlier, flags=frozenset({"\\Flagged"}))
    assert reads.in_days(starred, SearchQuery(where=flagged), berlin)
    assert not reads.in_days(earlier, SearchQuery(where=flagged), berlin)


def test_the_index_answers_a_tree_without_text_only() -> None:
    assert reads.readable(SearchQuery(where=Negated(SearchTerm("sender", "a"))))
    assert not reads.readable(SearchQuery(where=_either(SearchTerm("text", "a"))))
    assert not reads.readable(
        SearchQuery(where=_either(SearchTerm("sender", "a"), Negated(SearchTerm("text", "b"))))
    )
    # Nor is a text term ever compiled on the rows (as a flag, or anything else).
    with pytest.raises(ValueError, match="text term"):
        reads._term(SearchTerm("text", "a"), UTC_ZONE, MailIndexMessage, None)  # noqa: SLF001


def test_combined_ands_the_groups_of_both() -> None:
    first = parse_search("from:ada (a OR b)")
    both = combined(first, parse_search("-c is:unread"), "differ")
    assert both.sender == "ada"
    assert both.unread is True
    assert both.where == AllOf(
        (
            _either(SearchTerm("text", "a"), SearchTerm("text", "b")),
            Negated(SearchTerm("text", "c")),
        )
    )
    # A field in the other's group is no conflict.
    assert combined(first, parse_search("from:bob OR x"), "differ").sender == "ada"


def test_a_refusal_of_the_operators_never_quotes_the_query() -> None:
    for query in ("(secret", "secret OR", "in:secret (a OR b) -in:secret", "-account:secret"):
        with pytest.raises(SearchSyntaxError) as refused:
            parse_search(query)
        assert "secret" not in refused.value.message
        assert refused.value.message


def test_a_saved_searchs_line_reads_as_it_was_saved() -> None:
    """A saved search never held words (the index cannot search them), and every operator is a
    word to the grammar before them (``OR``, ``-x``, ``(x``), with ``)`` one only while a group is
    open: a line without words reads now as it did then, parentheses in its values included."""
    for line, fields in (
        ("in:Archive(2024) is:unread", {"folder": "Archive(2024)", "unread": True}),
        ("subject:smile:) from:-ada", {"subject": "smile:)", "from": "-ada"}),
        ("from:(a to:b)", {"from": "(a", "to": "b)"}),
        ('in:"x (y)" account:2', {"folder": "x (y)", "account": "2"}),
    ):
        assert parse_search(line).as_json() == fields
    # The lines with operators were words, which a view refuses: none was ever saved.
    for line in ("from:a OR from:b", "-is:read", "(is:unread)"):
        assert parse_search(line).where is not None


def test_a_filter_drafted_from_a_search_leaves_its_groups_out() -> None:
    query = SearchQuery(sender="shop", where=Negated(SearchTerm("unread", True)))
    assert search_draft(query).dropped == ["query"]


def _view(client: TestClient, user: User, db: Session) -> int:
    """A view of a folder of three messages, each with its UID as its subject: from Ada (read),
    Bob and Cy, newest last."""
    work = added(client, new_account("work"))
    inbox = ready(db, user, work, "INBOX")
    at = DAY + timedelta(hours=1)
    senders = ("Ada ada@x", "Bob bob@x", "Cy cy@x")
    db.add_all(
        message(
            inbox,
            user.id,
            uid,
            received=at + timedelta(hours=uid),
            sender_text=sender,
            subject=str(uid),
            flags=["\\Seen"] if uid == 1 else [],
        )
        for uid, sender in enumerate(senders, start=1)
    )
    db.commit()
    sources = [{"account_id": work, "folder": "INBOX"}]
    created = client.post(f"{MAIL}/views", json={"name": "Work", "sources": sources})
    view: int = created.json()["id"]
    return view


def _uids(page: dict[str, Any]) -> list[int]:
    return [int(item["subject"]) for item in page["messages"]]


def test_a_search_takes_its_groups_as_a_line(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    view = _view(user_client, user, db_session)

    def search(**body: Any) -> Any:
        return user_client.post(f"{MAIL}/search", json={"view": view, **body})

    assert _uids(search(query="from:ada OR from:cy").json()) == [3, 1]
    assert _uids(search(query="-from:ada", unread=True).json()) == [3, 2]
    assert _uids(search(query="from:ada OR from:bob", unread=True).json()) == [2]
    # A field in a group is no conflict; one at the top is.
    assert _uids(search(query="from:cy OR from:ada", **{"from": "ada"}).json()) == [1]
    for refused in ({"query": "in:INBOX"}, {"query": "(a"}, {"query": "from:cy", "from": "ada"}):
        answer = search(**refused)
        assert (answer.status_code, answer.json()["detail"]["code"]) == (400, "invalid_argument")
    assert search(query="a" * 2001).status_code == 422
    # A line that does not parse says why as the syntax's code.
    assert search(query="(a").json()["detail"]["syntax"] == "unbalanced_parens"
    assert search(query="in:X OR a").json()["detail"]["syntax"] == "scope_in_group"
    saved = user_client.post(f"{MAIL}/views", json={"name": "Bad", "query": "a OR"})
    assert saved.json()["detail"]["syntax"] == "dangling_or"
    # OR binds tighter than terms side by side, as in Gmail: read, and from Ada or Cy.
    assert _uids(search(query="is:read from:ada OR from:cy").json()) == [1]
    # A word in a group reads a body's text, which the index never holds: read live (here no
    # server answers).
    live = search(query="a OR from:ada").json()
    assert [failure["code"] for failure in live["failures"]] == ["unreachable"]


def test_a_cursor_goes_on_only_with_its_own_search(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    view = _view(user_client, user, db_session)

    def search(**body: Any) -> Any:
        return user_client.post(f"{MAIL}/search", json={"view": view, "limit": 1, **body})

    first = search(query="from:ada OR from:cy").json()
    assert _uids(first) == [3]
    cursor = first["next_cursor"]
    assert _uids(search(query="from:ada OR from:cy", cursor=cursor).json()) == [1]
    # The same search written another way is the same search.
    assert _uids(search(query="(from:ada OR from:cy)", cursor=cursor).json()) == [1]
    for other in ({"query": "from:ada OR from:bob"}, {"query": "-from:ada"}, {"unread": True}):
        refused = search(cursor=cursor, **other)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (400, "invalid_argument")
    # The tag never takes a cursor as long as a list's past what a search takes.
    tag = len(read_service.bound_cursor("", SearchQuery()))
    assert service.MAX_CURSOR + tag == service.MAX_SEARCH_CURSOR
    # A cursor of no search at all (a list's) is refused too.
    inner = cursor.partition(".")[2]
    refused = search(query="from:ada OR from:cy", cursor=inner)
    assert refused.status_code == 400


def test_a_saved_view_of_a_search_with_groups_reads_them(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    _view(user_client, user, db_session)
    created = user_client.post(
        f"{MAIL}/views", json={"name": "Either", "query": "from:ada OR -is:read"}
    )
    assert created.status_code == 201
    page = user_client.get(f"{MAIL}/views/{created.json()['id']}/messages").json()
    assert _uids(page) == [3, 2, 1]
    refused = user_client.post(f"{MAIL}/views", json={"name": "Words", "query": "a OR b"})
    assert refused.status_code == 400


def test_the_date_terms_of_a_flat_line_stay_the_users_days() -> None:
    """A line without operators reads as before: its days are fields, compared as ever."""
    parsed = parse_search("after:2026-11-20 before:2026-11-21")
    assert (parsed.since, parsed.before, parsed.where) == (
        date(2026, 11, 20),
        date(2026, 11, 21),
        None,
    )


def test_a_negated_attachment_fails_only_the_live_folders_off_gmail(
    db_session: Session, user: User, sessions: sessionmaker[Session]
) -> None:
    """An index search whose tail reads folders live: one off Gmail cannot answer
    ``-has:attachment`` and fails alone (``unsupported``), as an account of a search read live
    does; the index's rows and the Gmail folder are still read."""
    _inbox_at(db_session, user, (0, 2))
    held = {Source(2, "[Gmail]/All Mail"): _at((9, 5)), Source(3, "Archive"): _at((8, 4))}
    asked: dict[Source, Any] = {}
    reader = _live_reader(held)

    def live(sources: list[Source], criteria: Any, **kwargs: Any) -> core.Page:
        """The fake reader, reporting the failures given as ``read_page`` does."""
        asked.update(criteria)
        page = cast("core.Page", reader(sources, criteria, **kwargs))
        return replace(page, failures=(*kwargs["account_failures"], *page.failures))

    connections: Any = SimpleNamespace(
        folders=lambda _: [], capabilities=lambda account: SimpleNamespace(gmail=account == 2)
    )
    picked = reads.index_sources(
        db_session, user.id, [Source(1, "INBOX")], gmail=lambda _: False, listing=lambda _: []
    )
    assert picked is not None
    page = read_service._mixed_page(  # noqa: SLF001
        SimpleNamespace(session_maker=sessions),  # type: ignore[arg-type]
        connections,
        live,
        user.id,
        picked,
        [(2, "[Gmail]/All Mail", None), (3, "Archive", None)],
        SearchQuery(where=Negated(SearchTerm("has_attachment", True))),
        UTC_ZONE,
        10,
        key=None,
        cursor=None,
        failures=(),
        group=False,
    )
    assert list(asked) == [Source(2, "[Gmail]/All Mail")]
    assert [(m.folder, m.uid) for m in page.messages] == [
        ("[Gmail]/All Mail", 9),
        ("INBOX", 2),
        ("INBOX", 0),
    ]
    failed = [(f.account, f.folder, f.code) for f in page.failures]
    assert failed == [(3, "Archive", "unsupported")]


def test_the_index_answers_a_negated_attachment_off_gmail(
    user_client: TestClient, db_session: Session, user: User
) -> None:
    """``-has:attachment`` alone is the index's to answer, never refused for the IMAP criteria a
    live read would need: in one folder, under a view (*Search in*), over all accounts."""
    view = _view(user_client, user, db_session)
    held = db_session.query(MailIndexMessage).filter_by(user_id=user.id, uid=2).one()
    held.has_attachments = True
    db_session.commit()
    [work] = [a["id"] for a in user_client.get("/api/v1/accounts").json()]

    def search(**body: Any) -> Any:
        found = user_client.post(f"{MAIL}/search", json={"query": "-has:attachment", **body})
        assert found.status_code == 200, found.text
        return found.json()

    assert _uids(search(account=work, folder="INBOX")) == [3, 1]
    assert _uids(search(view=view)) == [3, 1]
    assert _uids(search(account="*", folder="INBOX")) == [3, 1]
    assert _uids(search(view=view, unread=True)) == [3]
