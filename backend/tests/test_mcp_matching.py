"""Acting on every message a search matches over ``/mcp`` (``matching_count``, ``matching_act``),
against the test Dovecot: the count changes nothing, and the act is refused unless the search, the
action and the number are the ones counted and still hold."""

from __future__ import annotations

import re
from importlib import import_module
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select

from mailroom.auth.users import create_user
from mailroom.errors import mail_refusal
from mailroom.mail import tags
from mailroom.mcp.tools import mail_matching
from mailroom.models import AuditRecord
from mailroom.oauth.config import ACCOUNT_IDS_CLAIM
from mailroom_core.mail import MailError
from mailroom_core.testing import create_folders, mime
from tests.conftest import PASSWORD
from tests.test_mcp import MailAccounts, Mcp, stored
from tests.test_mcp import _mcp_application as _mcp_application  # the fixtures
from tests.test_mcp import ctx as ctx
from tests.test_mcp import mail as mail
from tests.test_mcp import mcp as mcp
from tests.test_mcp import token as token

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.orm import Session

    from mailroom.models import User

pytestmark = pytest.mark.usefixtures("numbered_accounts")

READ = {"kind": "flag", "seen": True}
TRASH = {"kind": "trash"}


@pytest.fixture
def login(mail: MailAccounts) -> str:
    """An account with four unread messages, three of them news."""
    login = mail.add()
    create_folders(mail.server, login, "Trash", "Done", "Sent")
    for subject in ("news one", "news two", "news three", "other"):
        mail.seed(login, mime(subject))
    return login


def unread(mail: MailAccounts, login: str) -> list[str]:
    return [subject for subject, flags in stored(mail, login, "INBOX") if "\\Seen" not in flags]


def confirmed(answer: str) -> dict[str, Any]:
    """The number and the confirmation an answer gives, as arguments of ``matching_act``."""
    found = re.search(r"messages (\d+) and confirmation (\d+\.[\w-]+\.[\w-]+)", answer)
    assert found, answer
    return {"messages": int(found.group(1)), "confirmation": found.group(2)}


def test_a_count_changes_nothing_and_its_confirmation_acts(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, db_session: Session, user: User
) -> None:
    counted = mcp.text(token, "matching_count", subject="news", action=READ)
    assert "3 message(s) would be marked read: INBOX of account 1, those the search" in counted
    assert "Nothing was changed." in counted
    assert "Only after their yes" in counted
    assert len(unread(mail, login)) == 4

    done = mcp.text(token, "matching_act", subject="news", action=READ, **confirmed(counted))
    assert "Done: 3 of 3 message(s). None remain." in done
    assert "1/INBOX: 3" in done
    assert unread(mail, login) == ["other"]
    records = db_session.scalars(select(AuditRecord).where(AuditRecord.user_id == user.id)).all()
    assert [(r.actor, r.action, r.result) for r in records] == [("agent", "bulk_flag", "ok")] * 3

    # The same confirmation again finds nothing left.
    again = mcp.error(token, "matching_act", subject="news", action=READ, **confirmed(counted))
    assert "0 messages match now; nothing was changed." in again
    assert "count again" in again


def test_a_confirmation_is_for_one_search_action_number_and_caller(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, user: User
) -> None:
    yes = confirmed(mcp.text(token, "matching_count", subject="news", action=READ))
    same = {"subject": "news", "action": READ, **yes}
    for change in (
        {"subject": "other"},
        {"subject": None},
        {"query": "is:unread"},
        {"folder": "Done"},
        {"account_id": "*"},
        {"subfolders": True},
        {"action": TRASH},
        {"action": {**READ, "flagged": True}},
        {"action": {"kind": "flag", "seen": False}},
        {"messages": 4},
        {"confirmation": "x"},
        {"confirmation": f"{'9' * 11}.{yes['confirmation'].split('.', 1)[1]}"},
        {"confirmation": re.sub(r"\.[\w-]+\.", f".{'A' * 32}.", yes["confirmation"])},
    ):
        refused = mcp.error(token, "matching_act", **{**same, **change})
        assert "that confirmation is not for this search" in refused, change
    other_app = mcp.verifier.issue(user.id)
    claims = mcp.verifier.tokens[other_app]
    claims.client_id = "another-app"
    assert "is not for this" in mcp.error(other_app, "matching_act", **same)
    claims.client_id = "client"
    claims.claims = {"grant_id": "8"}  # the same app, approved again
    assert "is not for this" in mcp.error(other_app, "matching_act", **same)
    assert len(unread(mail, login)) == 4
    # The account named or left out is the same one.
    assert "Done: 3 of 3" in mcp.text(token, "matching_act", **same, account_id=1)


def test_another_users_confirmation_is_none(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, db_session: Session
) -> None:
    yes = confirmed(mcp.text(token, "matching_count", account_id="*", action=TRASH))
    bob = mcp.verifier.issue(create_user(db_session, "bob", PASSWORD).id)
    refused = mcp.error(bob, "matching_act", account_id="*", action=TRASH, **yes)
    assert "is not for this" in refused
    assert mcp.error(bob, "matching_count", account_id=1, action=TRASH) == "No such account."
    assert len(stored(mail, login, "INBOX")) == 4


def test_a_number_that_changed_or_an_old_confirmation_changes_nothing(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    counted = mcp.text(token, "matching_count", subject="news", action=TRASH)
    mail.seed(login, mime("news four"))
    refused = mcp.error(token, "matching_act", subject="news", action=TRASH, **confirmed(counted))
    assert "4 messages match now; nothing was changed." in refused

    monkeypatch.setattr(mail_matching, "CONFIRMATION_SECONDS", -1)
    counted = mcp.text(token, "matching_count", subject="news", action=TRASH)
    refused = mcp.error(token, "matching_act", subject="news", action=TRASH, **confirmed(counted))
    assert "over an hour old" in refused
    assert len(stored(mail, login, "INBOX")) == 5


def test_many_messages_take_several_calls_on_one_yes(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("mailroom_core.mail.bulk.BULK_BATCH", 1)
    move = {"kind": "move", "folder": "Done"}
    counted = mcp.text(token, "matching_count", subject="news", action=move)
    assert "3 message(s) would be moved to Done" in counted
    with monkeypatch.context() as patch:
        patch.setattr(mail_matching, "TURN_SECONDS", 0.0)
        first = mcp.text(token, "matching_act", subject="news", action=move, **confirmed(counted))
    assert "Done: 1 of 3 message(s). 2 remain. The user's yes covers them" in first
    rest = mcp.text(token, "matching_act", subject="news", action=move, **confirmed(first))
    assert "Done: 2 of 2 message(s). None remain." in rest
    assert "1/INBOX: 2 to Done" in rest
    assert len(stored(mail, login, "Done")) == 3
    assert [subject for subject, _ in stored(mail, login, "INBOX")] == ["other"]


def test_mail_arriving_between_two_batches_stops_it(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("mailroom_core.mail.bulk.BULK_BATCH", 1)
    counted = mcp.text(token, "matching_count", subject="news", action=READ)
    act = mail_matching.service.act_on_matching

    def then_news(*args: Any, **changes: Any) -> Any:
        done = act(*args, **changes)
        mail.seed(login, mime("news again"))
        return done

    monkeypatch.setattr(mail_matching.service, "act_on_matching", then_news)
    done = mcp.text(token, "matching_act", subject="news", action=READ, **confirmed(counted))
    assert "Done: 1 of 3 message(s). Then it stopped:" in done
    assert "3 messages match now" in done
    assert "ask them with the new number" in done
    assert "confirmation" not in done


def test_what_cannot_be_done_is_refused_at_the_count(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refused(**arguments: Any) -> str:
        return mcp.error(token, "matching_count", **arguments)

    assert refused(action={"kind": "move", "folder": "Sent"})
    assert "never deletes permanently" in refused(folder="Trash", action=TRASH)
    assert "Invalid arguments" in refused(action={"kind": "delete"})
    assert "Invalid arguments" in refused(subject="news")
    assert refused(action={"kind": "flag"})
    assert refused(action={"kind": "tag", "add": ["Nope"]}) == 'No tag is named "Nope".'
    nothing = mcp.text(token, "matching_count", subject="absent", action=TRASH)
    assert nothing.startswith("No message matches")
    whole = mcp.text(token, "matching_count", action=TRASH)
    assert "no search criteria, so every message there" in whole
    monkeypatch.setattr(mail_matching.service, "BULK_MAX", 3)
    many = mcp.text(token, "matching_count", action=TRASH)
    assert "4 messages match, and at most 3" in many
    assert "confirmation" not in many
    assert len(stored(mail, login, "INBOX")) == 4


def test_tags_are_given_by_name_and_an_app_keeps_to_its_accounts(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, db_session: Session, user: User
) -> None:
    tags.create(db_session, user.id, "Reading", "blue")
    other = mail.add("home")
    mail.seed(other, mime("news at home"))
    narrow = mcp.verifier.issue(user.id)
    narrowed = mcp.verifier.tokens[narrow]
    narrowed.claims = {**(narrowed.claims or {}), ACCOUNT_IDS_CLAIM: [1]}
    tag = {"kind": "tag", "add": ["reading"]}
    counted = mcp.text(narrow, "matching_count", account_id="*", subject="news", action=tag)
    assert "3 message(s) would be tagged reading: INBOX of every account" in counted
    done = mcp.text(
        narrow, "matching_act", account_id="*", subject="news", action=tag, **confirmed(counted)
    )
    assert "Done: 3 of 3" in done
    assert stored(mail, other, "INBOX") == [("news at home", ())]
    assert "4 message(s)" in mcp.text(
        token, "matching_count", account_id="*", subject="news", action=READ
    )


def test_as_many_other_messages_are_not_the_ones_confirmed(
    mcp: Mcp, token: str, mail: MailAccounts, login: str
) -> None:
    counted = mcp.text(token, "matching_count", subject="news", action=READ)
    act = {"subject": "news", "action": READ, **confirmed(counted)}
    assert "Done: 3 of 3" in mcp.text(token, "matching_act", **act)
    for subject in ("news 4", "news 5", "news 6"):
        mail.seed(login, mime(subject))
    refused = mcp.error(token, "matching_act", **act)
    assert "3 messages match now, not all the same ones; nothing was changed." in refused
    assert "ask them with the new number" in refused
    assert len(unread(mail, login)) == 4


def test_too_many_by_now_changes_nothing(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    counted = mcp.text(token, "matching_count", subject="news", action=TRASH)
    monkeypatch.setattr("mailroom_core.mail.bulk.BULK_MAX", 2)
    refused = mcp.error(token, "matching_act", subject="news", action=TRASH, **confirmed(counted))
    assert "Narrow the search. That batch changed nothing." in refused
    assert len(stored(mail, login, "INBOX")) == 4


def test_messages_without_an_attachment_cannot_be_asked_for(
    mcp: Mcp, token: str, mail: MailAccounts, login: str
) -> None:
    refused = mcp.error(token, "matching_count", has_attachment=False, action=TRASH)
    assert "cannot ask for messages without an attachment" in refused
    yes = confirmed(mcp.text(token, "matching_count", action=TRASH))
    refused = mcp.error(token, "matching_act", has_attachment=False, action=TRASH, **yes)
    assert "cannot ask for messages without an attachment" in refused
    assert len(stored(mail, login, "INBOX")) == 4


def test_one_act_of_a_user_runs_at_a_time(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, user: User
) -> None:
    act = {"subject": "news", "action": READ}
    act |= confirmed(mcp.text(token, "matching_count", **act))
    with mail_matching.ONE_AT_A_TIME.slot(user.id):
        assert "still running: nothing was changed" in mcp.error(token, "matching_act", **act)
    assert len(unread(mail, login)) == 4
    assert "Done: 3 of 3" in mcp.text(token, "matching_act", **act)


def test_an_account_left_out_is_told_before_asking(
    mcp: Mcp, token: str, mail: MailAccounts, login: str
) -> None:
    mail.add("home", password="wrong")
    everywhere = {"account_id": "*", "subject": "news", "action": READ}
    counted = mcp.text(token, "matching_count", **everywhere)
    assert "3 message(s) would be marked read: INBOX of every account" in counted
    left_out = counted.index("Not searched, and left out; tell the user so")
    assert left_out < counted.index("ask whether to go on")
    done = mcp.text(token, "matching_act", **everywhere, **confirmed(counted))
    assert "Done: 3 of 3" in done
    assert "Not searched, and left out" in done
    assert unread(mail, login) == ["other"]


def failing(
    monkeypatch: pytest.MonkeyPatch, name: str, *folders: str, code: Any = "timeout"
) -> None:
    """Has mailroom-core's ``name`` fail with ``code`` on the messages of ``folders``."""
    bulk = import_module("mailroom_core.mail.bulk")
    works: Callable[..., Any] = getattr(bulk, name)

    def acts(connections: Any, group: Any, *args: Any, **changes: Any) -> Any:
        if group.folder in folders:
            raise MailError(code)
        return works(connections, group, *args, **changes)

    monkeypatch.setattr(bulk, name, acts)


def test_a_folder_that_fails_leaves_the_others_done_and_every_failure_told(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    mail.seed(login, mime("news done"), "Done")
    everything = {"folder": "*", "subject": "news", "action": READ}
    counted = mcp.text(token, "matching_count", **everything)
    assert "4 message(s) would be marked read: every folder but Junk and Trash" in counted

    with monkeypatch.context() as patch:
        failing(patch, "_flag_group", "INBOX", "Done")
        refused = mcp.error(token, "matching_act", **everything, **confirmed(counted))
    assert "Done: 0 of 4 message(s). Some failed, as below." in refused
    assert "1/INBOX: The mail server did not answer in time." in refused
    assert "1/Done: The mail server did not answer in time." in refused
    assert len(unread(mail, login)) == 4

    with monkeypatch.context() as patch:
        failing(patch, "_flag_group", "Done")
        partly = mcp.text(token, "matching_act", **everything, **confirmed(counted))
    assert "Done: 3 of 4 message(s). Some failed, as below." in partly
    assert "1/INBOX: 3" in partly
    assert "1/Done: The mail server did not answer in time." in partly
    assert "count again with matching_count" in partly
    assert "and confirmation" not in partly
    assert unread(mail, login) == ["other"]


def test_a_move_that_fails_sends_to_the_destination_not_to_a_new_count(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    move = {"subject": "news", "action": {"kind": "move", "folder": "Done"}}
    yes = confirmed(mcp.text(token, "matching_count", **move))
    failing(monkeypatch, "_move", "INBOX")
    refused = mcp.error(token, "matching_act", **move, **yes)
    assert "look in the destination folder before anything else" in refused
    assert "count again" not in refused


def test_a_folder_refused_before_any_change_is_said_to_be_unchanged(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    mail.seed(login, mime("news sent"), "Sent")
    move = {"folder": "*", "subject": "news", "action": {"kind": "move", "folder": "Done"}}
    yes = confirmed(mcp.text(token, "matching_count", **move))
    with monkeypatch.context() as patch:
        failing(patch, "_move", "INBOX", "Sent", code="stale_reference")
        refused = mcp.error(token, "matching_act", **move, **yes)
    assert "The last batch changed nothing in the folders that failed. Tell the user." in refused
    assert "may have been" not in refused

    # One of two refused, the other maybe changed: the unsure one decides.
    with monkeypatch.context() as patch:
        failing(patch, "_move", "INBOX", code="stale_reference")
        failing(patch, "_move", "Sent")
        refused = mcp.error(token, "matching_act", **move, **yes)
    assert "look in the destination folder before anything else" in refused


def test_the_inbox_is_one_folder_in_any_case(
    mcp: Mcp, token: str, mail: MailAccounts, login: str, db_session: Session, user: User
) -> None:
    act = {"folder": "inbox", "subject": "news", "action": READ}
    act |= confirmed(mcp.text(token, "matching_count", **act))
    assert "1/INBOX: 3" in mcp.text(token, "matching_act", **act)
    records = db_session.scalars(select(AuditRecord).where(AuditRecord.user_id == user.id)).all()
    assert [record.detail["folder"] for record in records] == ["INBOX"] * 3


@pytest.mark.parametrize("first", [True, False])
@pytest.mark.parametrize(
    ("failure", "said", "unsure"),
    [
        (mail_refusal("timeout", "No answer in time."), "No answer in time.", True),
        (mail_refusal("busy", "Try again."), "That batch changed nothing.", False),
        (RuntimeError("secret detail"), "It failed unexpectedly.", True),
    ],
)
def test_a_batch_that_fails_tells_what_was_done(
    mcp: Mcp,
    token: str,
    mail: MailAccounts,
    login: str,
    monkeypatch: pytest.MonkeyPatch,
    first: bool,
    failure: Exception,
    said: str,
    unsure: bool,
) -> None:
    monkeypatch.setattr("mailroom_core.mail.bulk.BULK_BATCH", 1)
    act = {"subject": "news", "action": READ}
    act |= confirmed(mcp.text(token, "matching_count", **act))
    works, calls = mail_matching.service.act_on_matching, [] if first else [None]

    def then_fails(*args: Any, **changes: Any) -> Any:
        if not calls:
            raise failure
        calls.pop()
        return works(*args, **changes)

    monkeypatch.setattr(mail_matching.service, "act_on_matching", then_fails)
    told = (mcp.error if first else mcp.text)(token, "matching_act", **act)
    assert said in told
    assert "secret detail" not in told
    assert ("Some more messages may have been changed" in told) is unsure
    assert ("Done: 1 of 3 message(s). Then it stopped" in told) is not first
    assert "and confirmation" not in told
    assert len(unread(mail, login)) == (4 if first else 3)
