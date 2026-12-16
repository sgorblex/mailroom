"""Tags: how they are named and kept, and how they are found, read and set."""

import imaplib
from typing import TYPE_CHECKING, cast
from unittest.mock import MagicMock

import pytest

from mailroom_core.filters.actions.tags import AddTag, RemoveTag
from mailroom_core.filters.criteria.tags import HasTag, LacksTag
from mailroom_core.filters.message import Message
from mailroom_core.filters.selected import Selected
from mailroom_core.mail import (
    STAR,
    BulkTag,
    MailboxContext,
    MailError,
    SearchQuery,
    Tag,
    TagKey,
    check_tag_name,
    fetch_sources,
    holds_tag,
    search_arguments,
    search_uids,
    store_tags,
    tag_keyword,
)
from mailroom_core.mail.bulk import _pending
from mailroom_core.mail.search import AnyOf, Negated, SearchTerm

if TYPE_CHECKING:
    from imapclient import IMAPClient

WORK = Tag("work", "Work", "Work")
TRIP = Tag("$MailroomTag-ab12cd34", "Viaggi è", "Trip")


def context(*, gmail: bool = False, keywords: bool = True, path: str = "INBOX") -> MailboxContext:
    client = MagicMock()
    client.has_capability.side_effect = lambda name: gmail and name == "X-GM-EXT-1"
    client._raw_command_untagged.return_value = [b""]  # noqa: SLF001
    client.list_folders.return_value = []
    tags = {tag.keyword.lower(): tag for tag in (WORK, TRIP)}
    return MailboxContext(
        cast("IMAPClient", client),
        path,
        False,
        uid_validity=1,
        exists=1,
        uid_next=None,
        account=1,
        keywords=keywords and not gmail,
        handled_lookup=lambda: STAR,
        tags_lookup=lambda: tags,
    )


def searched(on: MailboxContext, criteria: list[object]) -> bytes:
    search_uids(on, criteria)
    client = cast("MagicMock", on.client)
    (_, arguments), _ = client._raw_command_untagged.call_args  # noqa: SLF001
    return b" ".join(arguments)


@pytest.mark.parametrize(
    ("name", "keyword"),
    [
        ("Work", "work"),
        ("  Next   trip ", "next_trip"),
        ("v1.2-beta", "v1.2-beta"),
    ],
)
def test_a_plain_name_is_its_keyword_as_thunderbird_makes_it(name: str, keyword: str) -> None:
    assert tag_keyword(name) == keyword


@pytest.mark.parametrize(
    ("name", "taken"),
    [
        ("Viaggi è", ()),
        ("a&b", ()),
        ("re: x", ()),
        ("Junk", ()),
        ("$Forwarded", ()),
        ("x" * 65, ()),
        ("Work", ("WORK",)),
    ],
)
def test_a_name_that_gives_no_free_keyword_gets_one_made(name: str, taken: tuple[str]) -> None:
    keyword = tag_keyword(name, taken)
    assert keyword.startswith("$MailroomTag-")
    assert len(keyword) == len("$MailroomTag-") + 8
    assert search_arguments(["KEYWORD", keyword])[0][1] == keyword.encode()  # an atom


def test_a_tag_name_is_trimmed_and_checked() -> None:
    assert check_tag_name("  Next trip ") == "Next trip"
    assert check_tag_name("x" * 40) == "x" * 40


@pytest.mark.parametrize(
    "name",
    [
        "",
        "  ",
        "x" * 41,
        "a/b",
        "a*",
        "50%",
        'say "hi"',
        "a\\b",
        "a\nb",
        "Inbox",
        "[Gmail]/x",
        "Important",
        "sent MAIL",
        "Category_Social",
    ],
)
def test_what_cannot_be_a_tag_name_is_refused(name: str) -> None:
    with pytest.raises(MailError) as refused:
        check_tag_name(name)
    assert refused.value.code == "invalid_argument"


def test_a_message_holds_a_tag_by_keyword_or_by_label() -> None:
    assert holds_tag(WORK, ["\\Seen", "WORK"])
    assert not holds_tag(WORK, ["\\Seen"], ["Work"])
    assert holds_tag(WORK, [], ["\\Inbox", "work"], gmail=True)
    assert not holds_tag(WORK, ["work"], ["\\Inbox"], gmail=True)
    assert holds_tag(WORK, [], gmail=True, folder="Work")


@pytest.mark.parametrize(
    ("gmail", "path", "key", "yes", "no"),
    [
        (False, "INBOX", "work", b"(KEYWORD work)", b"(UNKEYWORD work)"),
        (False, "INBOX", "other", b"(KEYWORD other)", b"(UNKEYWORD other)"),
        (True, "INBOX", "WORK", b"(X-GM-LABELS Work)", b"(NOT X-GM-LABELS Work)"),
        (
            True,
            "INBOX",
            TRIP.keyword,
            b'(X-GM-LABELS "Viaggi &AOg-")',
            b'(NOT X-GM-LABELS "Viaggi &AOg-")',
        ),
        # Gmail leaves the selected folder's own label out.
        (True, "Work", "work", b"(ALL)", b"(NOT ALL)"),
        # A keyword that is no tag of the user's is no label on Gmail.
        (True, "INBOX", "other", b"(NOT ALL)", b"(ALL)"),
    ],
)
def test_a_search_is_sent_as_the_account_keeps_the_tag(
    gmail: bool, path: str, key: str, yes: bytes, no: bytes
) -> None:
    on = context(gmail=gmail, path=path)
    assert searched(on, SearchQuery(tags=(TagKey(key),)).criteria()) == yes
    assert searched(on, SearchQuery(tags=(TagKey(key, held=False),)).criteria()) == no
    assert searched(on, HasTag(key).imap_query.criteria()) == yes
    assert searched(on, LacksTag(key).imap_query.criteria()) == no


@pytest.mark.parametrize(
    ("gmail", "yes"),
    [(False, b"(KEYWORD $MailroomTag-ab12cd34)"), (True, b'(X-GM-LABELS "Viaggi &AOg-")')],
)
def test_a_search_names_a_tag_by_its_name(gmail: bool, yes: bytes) -> None:
    on = context(gmail=gmail)
    either = AnyOf((SearchTerm("tag", "TRIP"), Negated(SearchTerm("tag", "trip"))))
    assert (
        searched(on, SearchQuery(where=either).criteria())
        == b"OR (" + yes + b") (NOT (" + yes + b"))"
    )
    unknown = SearchQuery(tags=(TagKey("Nowhere", by_name=True),))
    assert searched(on, unknown.criteria()) == b"(NOT ALL)"


def test_tag_criteria_are_checked_before_the_tags_are_known() -> None:
    assert search_arguments([TagKey("work"), "UNSEEN"]) == ([b"(ALL)", b"UNSEEN"], False)


def test_a_bulk_tag_change_reads_only_what_it_would_change() -> None:
    pending = _pending(BulkTag(add=("work",), remove=("home",)))
    assert pending == [["OR", [TagKey("work", held=False)], [TagKey("home")]]]


def test_tags_are_stored_as_keywords() -> None:
    on = context()
    store_tags(on, [5], add=[WORK], remove=[TRIP])
    client = cast("MagicMock", on.client)
    client.add_flags.assert_called_once_with([5], [b"work"], silent=True)
    client.remove_flags.assert_called_once_with([5], [b"$MailroomTag-ab12cd34"], silent=True)
    store_tags(on, [], add=[WORK])
    client.add_flags.assert_called_once()


def test_a_label_is_created_once_and_stored() -> None:
    on = context(gmail=True)
    client = cast("MagicMock", on.client)
    store_tags(on, [5], add=[WORK])
    client.create_folder.assert_called_once_with("Work")
    client.add_gmail_labels.assert_called_once_with([5], ["Work"], silent=True)

    client.list_folders.return_value = [((), b"/", "Work")]
    store_tags(on, [6], add=[WORK])
    client.create_folder.assert_called_once()
    store_tags(on, [6], remove=[WORK])
    client.remove_gmail_labels.assert_called_once_with([6], ["Work"], silent=True)
    client.add_flags.assert_not_called()


def test_a_label_gmail_has_in_another_case_is_taken_over() -> None:
    on = context(gmail=True)
    client = cast("MagicMock", on.client)
    client.create_folder.side_effect = imaplib.IMAP4.error("[ALREADYEXISTS] Duplicate folder")
    store_tags(on, [5], add=[WORK])
    client.add_gmail_labels.assert_called_once_with([5], ["Work"], silent=True)
    client.create_folder.side_effect = imaplib.IMAP4.error("[CANNOT] Nope")
    with pytest.raises(imaplib.IMAP4.error):
        store_tags(on, [5], add=[WORK])


@pytest.mark.parametrize("keyword", ["\\Deleted", "$Junk", "a b", "x)(y", "a\r\nb", "è", "k" * 65])
def test_what_is_no_keyword_is_never_set(keyword: str) -> None:
    on = Selected(context(), "/")
    for action in (AddTag(keyword), RemoveTag(keyword)):
        with pytest.raises(MailError) as refused:
            action.execute(on, [1])
        assert refused.value.code == "invalid_argument"
    client = cast("MagicMock", on.context.client)
    client.add_flags.assert_not_called()
    client.remove_flags.assert_not_called()


def test_a_server_without_keywords_keeps_no_tags() -> None:
    on = context(keywords=False)
    with pytest.raises(MailError) as refused:
        store_tags(on, [5], add=[WORK])
    assert refused.value.code == "unsupported"
    cast("MagicMock", on.client).add_flags.assert_not_called()


def test_filters_add_remove_and_match_tags() -> None:
    on = Selected(context(), "/")
    AddTag("work").execute(on, [1])
    RemoveTag("work").execute(on, [2])
    client = cast("MagicMock", on.context.client)
    client.add_flags.assert_called_once_with([1], [b"work"], silent=True)
    client.remove_flags.assert_called_once_with([2], [b"work"], silent=True)
    assert on.changed == {(1, "INBOX")}

    tagged = Message(1, MagicMock(), [], tags=("work",))
    keyword = Message(2, MagicMock(), [b"OTHER"])
    plain = Message(3, MagicMock(), [b"\\Flagged"])
    candidates = {1: tagged, 2: keyword, 3: plain}
    assert list(HasTag("WORK").select(candidates)) == [1]
    assert list(HasTag("other").select(candidates)) == [2]
    assert list(LacksTag("work").select(candidates)) == [2, 3]


def test_a_filter_on_gmail_needs_one_of_the_users_tags() -> None:
    on = Selected(context(gmail=True), "/")
    with pytest.raises(MailError) as refused:
        AddTag("other").execute(on, [1])
    assert refused.value.code == "invalid_argument"
    cast("MagicMock", on.context.client).add_gmail_labels.assert_not_called()


def test_a_filter_does_not_remove_a_tag_in_its_labels_own_folder() -> None:
    on = Selected(context(gmail=True, path="Work"), "/")
    with pytest.raises(MailError) as refused:
        RemoveTag("work").execute(on, [1])
    assert refused.value.code == "invalid_argument"
    cast("MagicMock", on.context.client).remove_gmail_labels.assert_not_called()


def test_a_fetched_message_says_which_tags_it_holds() -> None:
    on = context(gmail=True)
    client = cast("MagicMock", on.client)
    client.fetch.return_value = {
        1: {b"BODY[]": b"x", b"FLAGS": (), b"X-GM-LABELS": (b"Viaggi &AOg-", b"Work")},
        2: {b"BODY[]": b"x", b"FLAGS": (b"work",), b"X-GM-LABELS": ()},
    }
    found = fetch_sources(on, [1, 2])
    assert "X-GM-LABELS" in client.fetch.call_args[0][1]
    assert (found[1].tags, found[2].tags) == (("work", TRIP.keyword), ())

    keyword = context()
    cast("MagicMock", keyword.client).fetch.return_value = {
        1: {b"BODY[]": b"x", b"FLAGS": (b"\\Seen", b"WORK")}
    }
    assert fetch_sources(keyword, [1])[1].tags == ("work",)
    assert "X-GM-LABELS" not in cast("MagicMock", keyword.client).fetch.call_args[0][1]
