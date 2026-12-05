"""Another client's filters read into filter specs (``mailroom.filters.imports``), and brought in
as a rule set through the API."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from mailroom.filters.imports.sieve import SieveSyntaxError, sieve_filters
from mailroom.filters.imports.thunderbird import ThunderbirdSyntaxError, thunderbird_filters
from mailroom.filters.service import checked_spec
from tests.test_api_accounts import dev_mailbox_account

if TYPE_CHECKING:
    from fastapi import FastAPI
    from starlette.testclient import TestClient

    from mailroom.filters.imports.common import Imported
    from mailroom_core.testing import ImapTestServer

ROUNDCUBE = r"""require ["fileinto", "imap4flags"];
# rule:[Lists]
if header :contains "list-id" "dev.example.org"
{
	fileinto "INBOX.Lists";
	stop;
}
# rule:[Boss]
if anyof (address :is "from" "boss@corp.example", header :matches "subject" "*URGENT*")
{
	addflag "\\Flagged";
}
elsif address :domain :is "from" "spam.example" { discard; }
else { keep; }
# rule:[Paused]
if false # header :contains "subject" "lottery"
{
	fileinto "Junk";
}
# rule:[Big]
if size :over 1M { fileinto "Big"; }
if header :contains "subject" "invoice" { redirect "books@example.org"; fileinto "Invoices"; }
"""

THUNDERBIRD = r"""version="9"
logging="no"
name="Newsletters"
enabled="yes"
type="17"
action="Move to folder"
actionValue="imap://me%40example.org@imap.example.org/INBOX/News%20letters"
action="Mark read"
condition="OR (from,contains,news@shop.example) OR (subject,begins with,[Weekly])"
name="Not to me"
enabled="no"
type="17"
action="Mark flagged"
condition="AND (to or cc,isn't,me@example.org) AND (\"List-Id\",contains,foo.example)"
name="Local"
enabled="yes"
type="17"
action="Move to folder"
actionValue="mailbox://nobody@Local%20Folders/Archive"
condition="ALL"
name="Old"
enabled="yes"
type="17"
action="Delete"
action="Forward"
actionValue="someone@example.org"
condition="AND (age in days,is greater than,30)"
"""


def by_name(filters: list[Imported]) -> dict[str, Imported]:
    return {each.name: each for each in filters}


def test_a_roundcube_script_becomes_filters_in_order() -> None:
    filters = sieve_filters(ROUNDCUBE, lambda name: name.split("."))
    assert [each.name for each in filters] == [
        "Lists",
        "Boss",
        "Boss, otherwise",
        "Paused",
        "Big",
        "Sieve rule 6",
    ]
    named = by_name(filters)
    assert named["Lists"].spec == {
        "criterion": {"type": "list_is", "args": {"list_id": "dev.example.org"}},
        "action": {"type": "move_to", "args": {"folder": ["INBOX", "Lists"]}},
    }
    boss = {
        "or": [
            {"type": "from_is", "args": {"addr": "boss@corp.example"}},
            {"type": "subject_matches", "args": {"pattern": "(?i).*URGENT.*"}},
        ]
    }
    assert named["Boss"].spec == {"criterion": boss, "action": {"type": "star"}}
    # An elsif holds only where the tests before it did not.
    assert named["Boss, otherwise"].spec == {
        "criterion": {
            "and": [
                {"not": boss},
                {
                    "type": "from_domain",
                    "args": {"domain": "spam.example", "incl_subdomains": False},
                },
            ]
        },
        "action": {"type": "trash"},
    }
    # Roundcube's disabled rule comes in, disabled.
    assert not named["Paused"].enabled
    assert named["Paused"].spec is not None
    assert named["Big"].spec is None
    assert named["Big"].problem == "a size test"
    assert named["Sieve rule 6"].left_out == ["redirect"]
    for each in filters:
        if each.spec is not None:
            checked_spec(each.spec)


def chain(text: str) -> list[Imported]:
    return sieve_filters(text, lambda name: [name])


def criteria(filters: list[Imported]) -> list[object]:
    return [None if each.spec is None else each.spec["criterion"] for each in filters]


def subject_is(text: str) -> dict[str, object]:
    return {"type": "subject_matches", "args": {"pattern": f"(?i){text}"}}


def test_each_elsif_holds_only_where_every_test_before_it_did_not() -> None:
    script = r"""
        if header :is "subject" "a" { discard; }
        elsif header :is "subject" "b" { discard; }
        elsif header :is "subject" "c" { discard; }
        else { addflag "\\Seen"; }
    """
    a, b, c = subject_is("a"), subject_is("b"), subject_is("c")
    assert criteria(chain(script)) == [
        a,
        {"and": [{"not": a}, b]},
        {"and": [{"not": {"or": [a, b]}}, c]},
        {"not": {"or": [a, b, c]}},
    ]


def test_a_stop_keeps_later_filters_off_the_mail_its_branch_took() -> None:
    script = r"""
        if header :is "subject" "a" { addflag "\\Seen"; stop; }
        if header :is "subject" "b" { fileinto "B"; stop; }
        if header :is "subject" "c" { addflag "\\Flagged"; }
        stop;
        if header :is "subject" "d" { discard; }
    """
    a, b, c = subject_is("a"), subject_is("b"), subject_is("c")
    # The move takes "b" mail away anyway; nothing after the last stop runs.
    assert criteria(chain(script)) == [a, {"and": [b, {"not": a}]}, {"and": [c, {"not": a}]}]


def test_a_test_no_filter_can_say_leaves_out_its_branch_and_those_after_it() -> None:
    script = 'if exists "x" { discard; } elsif header :is "subject" "a" { discard; } else { keep; }'
    filters = chain(script)
    assert (filters[0].spec, filters[0].problem) == (None, "an exists test")
    assert len(filters) == 3
    assert all(each.spec is None for each in filters)
    assert filters[1].problem is not None
    assert filters[1].problem.startswith("a branch after one that cannot be imported")


@pytest.mark.parametrize(
    ("test", "problem"),
    [
        ('header :regex "subject" "a)|(.*"', "the regular expression"),
        ('header :comparator "i;octet" :is "subject" "A"', "the comparator i;octet"),
        ('address :user "to" "me"', "the :user option"),
        ('header :domain "from" "x.org"', "the :domain option"),
        ('header :contains "list-id" "dev"', "List-Id"),
        ('body :is "hello"', "a body test with :is"),
        ('body :matches "hello*"', "a body test with :matches"),
    ],
)
def test_what_a_filter_cannot_say_is_left_out_not_widened(test: str, problem: str) -> None:
    (only,) = chain(f"if {test} {{ discard; }}")
    assert only.spec is None
    assert only.problem is not None
    assert only.problem.startswith(problem)


def test_from_contains_reads_the_senders_name_too() -> None:
    (only,) = chain('if header :contains "from" "Amazon" { discard; }')
    assert only.spec is not None
    assert only.spec["criterion"] == {
        "or": [
            {"type": "from_contains", "args": {"addr": "Amazon"}},
            {"type": "from_matches_name", "args": {"pattern": "(?i).*Amazon.*"}},
        ]
    }


def test_a_case_blind_comparator_and_an_open_body_wildcard_are_kept() -> None:
    script = (
        'if allof (header :comparator "i;ascii-casemap" :is "subject" "a",'
        ' body :matches "*sale*") { discard; }'
    )
    (only,) = chain(script)
    assert only.spec is not None
    assert only.spec["criterion"] == {
        "and": [subject_is("a"), {"type": "body_matches", "args": {"pattern": "(?i).*sale.*"}}]
    }


def test_a_thunderbird_file_becomes_filters_in_order() -> None:
    named = by_name(thunderbird_filters(THUNDERBIRD))
    assert list(named) == ["Newsletters", "Not to me", "Local", "Old"]
    assert named["Newsletters"].spec == {
        "criterion": {
            "or": [
                {
                    "or": [
                        {"type": "from_contains", "args": {"addr": "news@shop.example"}},
                        {
                            "type": "from_matches_name",
                            "args": {"pattern": r"(?i).*news@shop\.example.*"},
                        },
                    ]
                },
                {"type": "subject_matches", "args": {"pattern": r"(?i)\[Weekly\].*"}},
            ]
        },
        "action": {
            "seq": [
                {"type": "move_to", "args": {"folder": ["INBOX", "News letters"]}},
                {"type": "mark_as_read"},
            ]
        },
    }
    assert not named["Not to me"].enabled
    assert named["Not to me"].spec == {
        "criterion": {
            "and": [
                {
                    "not": {
                        "type": "to_is",
                        "args": {"addr": "me@example.org", "incl_cc": True, "incl_bcc": False},
                    }
                },
                {"type": "list_is", "args": {"list_id": "foo.example"}},
            ]
        },
        "action": {"type": "star"},
    }
    assert named["Local"].spec is None
    assert named["Local"].problem is not None
    assert "local folder" in named["Local"].problem
    assert named["Old"].spec == {
        "criterion": {"type": "older_than_days", "args": {"days": 30}},
        "action": {"type": "trash"},
    }
    assert named["Old"].left_out == ["Forward (someone@example.org)"]
    for each in named.values():
        if each.spec is not None:
            checked_spec(each.spec)


@pytest.mark.parametrize(
    "script",
    [
        'if header :contains "subject" "x" { fileinto "A";',
        'if header :is "subject" "x',
        "{ }",
        'elsif header :is "subject" "x" { discard; }',
        "".join(f'if header :is "subject" "{n}" {{ discard; }}\n' for n in range(501)),
    ],
)
def test_an_unreadable_script_is_refused(script: str) -> None:
    with pytest.raises(SieveSyntaxError):
        sieve_filters(script, lambda name: [name])


def test_an_unreadable_thunderbird_file_is_refused() -> None:
    with pytest.raises(ThunderbirdSyntaxError):
        thunderbird_filters('name="A"\nnot a line\n')


@pytest.fixture
def account(
    user_client: TestClient,
    imap_server: ImapTestServer,
    application: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> int:
    """An account on the test mail server, of a fresh mailbox."""
    added = dev_mailbox_account(user_client, imap_server, application, monkeypatch, "imports")
    identifier: int = added["id"]
    return identifier


def draft(client: TestClient, account: int, **body: Any) -> dict[str, Any]:
    response = client.post(f"/api/v1/accounts/{account}/filters/import-draft", json=body)
    assert response.status_code == 200, response.json()
    answer: dict[str, Any] = response.json()
    return answer


def test_the_draft_lists_filters_and_skipped_rules(user_client: TestClient, account: int) -> None:
    answer = draft(user_client, account, format="thunderbird", text=THUNDERBIRD)
    assert [each["name"] for each in answer["filters"]] == ["Newsletters", "Not to me", "Old"]
    assert answer["skipped"][0]["name"] == "Local"
    assert answer["skipped"][0]["code"] == "unsupported"
    newsletters = answer["filters"][0]
    # The test server has no such folder: the preview says so.
    assert newsletters["missing_folders"] == [["INBOX", "News letters"]]
    assert answer["filters"][2]["left_out"] == ["Forward (someone@example.org)"]


def test_a_sieve_folder_is_named_as_the_account_lists_it(
    user_client: TestClient, account: int
) -> None:
    script = 'require "fileinto"; if header :is "subject" "x" { fileinto "inbox"; }'
    answer = draft(user_client, account, format="sieve", text=script)
    (only,) = answer["filters"]
    assert only["spec"]["action"] == {"type": "move_to", "args": {"folder": ["INBOX"]}}
    assert only["missing_folders"] == []


def test_a_filter_the_app_refuses_is_skipped_with_why(
    user_client: TestClient, account: int
) -> None:
    script = 'if address :domain :is "from" "gmail.com" { discard; }'
    answer = draft(user_client, account, format="sieve", text=script)
    assert answer["filters"] == []
    (skipped,) = answer["skipped"]
    assert skipped["code"] == "public_provider_domain"
    assert "public mail provider" in skipped["reason"]


def test_an_unreadable_text_is_refused(user_client: TestClient, account: int) -> None:
    response = user_client.post(
        f"/api/v1/accounts/{account}/filters/import-draft",
        json={"format": "sieve", "text": "if {"},
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "import_unreadable"


def test_importing_creates_a_disabled_rule_set_on_inbox(
    user_client: TestClient, account: int
) -> None:
    response = user_client.post(
        f"/api/v1/accounts/{account}/filters/import",
        json={"format": "thunderbird", "text": THUNDERBIRD, "name": "From Thunderbird"},
    )
    assert response.status_code == 201, response.json()
    created = response.json()
    assert created["name"] == "From Thunderbird"
    assert created["folder"] == ["INBOX"]
    assert created["trigger"] == "automatic"
    assert not created["enabled"]
    filters = created["filters"]
    assert [(each["name"], each["enabled"]) for each in filters] == [
        ("Newsletters", True),
        ("Not to me", False),
        ("Old", True),
    ]
    assert [each["position"] for each in filters] == [0, 1, 2]


def test_nothing_to_import_is_refused(user_client: TestClient, account: int) -> None:
    text = 'name="Local"\naction="Move to folder"\nactionValue="mailbox://x@Local/A"\n'
    response = user_client.post(
        f"/api/v1/accounts/{account}/filters/import",
        json={"format": "thunderbird", "text": text, "name": "Nothing"},
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "nothing_to_import"
    listed = user_client.get(f"/api/v1/accounts/{account}/rule-sets").json()
    assert listed == []


def test_another_users_account_is_not_found(user_client: TestClient) -> None:
    response = user_client.post(
        "/api/v1/accounts/999999/filters/import-draft", json={"format": "sieve", "text": "keep;"}
    )
    assert response.status_code == 404
