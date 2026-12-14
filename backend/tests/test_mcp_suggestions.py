"""The filter suggestions over MCP: listed with what came from mail in the envelope, accepted
into a disabled rule set only, dismissed (``docs/requirements/mcp.md``)."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from sqlalchemy import select

from mailroom.filters import service as filters_service
from mailroom.models import Filter, RuleSet, SuggestionDismissal
from mailroom.oauth.config import ACCOUNT_IDS_CLAIM
from mailroom.suggestions import engine
from mailroom_core import mail as core
from tests.test_mcp import ENVELOPE, Mcp
from tests.test_mcp import _mcp_application as _mcp_application  # the fixtures
from tests.test_mcp import account as account
from tests.test_mcp import ctx as ctx
from tests.test_mcp import mcp as mcp
from tests.test_mcp import token as token
from tests.test_suggestion_engine import NOW, signal

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.models import User

pytestmark = pytest.mark.usefixtures("numbered_accounts")


@pytest.fixture(autouse=True)
def listed(monkeypatch: pytest.MonkeyPatch) -> None:
    """The account's folders, as its server would list them."""
    folders = [core.Folder("INBOX", "/", None, ())]
    monkeypatch.setattr(filters_service.mail_service, "folders", lambda *_, **__: folders)


@pytest.fixture
def suggested(db_session: Session, user: User, account: int) -> int:
    """A suggestion of trashing news@shop.example's mail from the account's INBOX."""
    for days in (1, 2, 3):
        signal(db_session, user, days, account_id=account, action="trash")
    [made] = engine.refresh(db_session, user.id, NOW)
    return made


def test_suggestions_are_listed_with_the_mail_in_the_envelope(
    mcp: Mcp, token: str, account: int, suggested: int
) -> None:
    [listed] = mcp.call(token, "suggestions_list")["suggestions"]

    assert (listed["id"], listed["kind"], listed["account_id"]) == (suggested, "new", account)
    assert (listed["action"], listed["agree"], listed["disagree"]) == ("trash", 3, 0)
    assert listed["keys"][0]["kind"] == "from"
    assert ENVELOPE.match(listed["keys"][0]["value"])
    assert all(ENVELOPE.match(item["sender"]) for item in listed["evidence"])
    # The spec holds the sender bare: not answered.
    assert "spec" not in listed


def test_accepting_puts_the_filter_in_a_new_disabled_rule_set(
    mcp: Mcp, token: str, db_session: Session, account: int, suggested: int
) -> None:
    accepted = mcp.call(token, "suggestion_accept", suggestion_id=suggested)

    assert "rule_set_enable" in accepted["note"]
    rule_set = db_session.get(RuleSet, accepted["rule_set_id"])
    assert rule_set is not None
    assert (rule_set.account_id, rule_set.folder, rule_set.enabled) == (account, ["INBOX"], False)
    added = db_session.get(Filter, accepted["filter_id"])
    assert added is not None
    assert added.rule_set_id == rule_set.id
    assert mcp.call(token, "suggestions_list") == {"suggestions": []}


def test_an_enabled_rule_set_is_refused(mcp: Mcp, token: str, account: int, suggested: int) -> None:
    rule_set = mcp.call(
        token,
        "rule_set_create",
        account_id=account,
        name="Inbox",
        folder=["INBOX"],
        trigger="manual",
    )["id"]
    mcp.call(token, "rule_set_enable", rule_set_id=rule_set)

    refused = mcp.error(token, "suggestion_accept", suggestion_id=suggested, rule_set_id=rule_set)

    assert "disable" in refused.lower()


def test_dismissing_for_every_action(
    mcp: Mcp, token: str, db_session: Session, suggested: int
) -> None:
    answer = mcp.call(token, "suggestion_dismiss", suggestion_id=suggested, every_action=True)

    assert answer == {"dismissed": True, "suggestion_id": suggested}
    [dismissal] = db_session.scalars(select(SuggestionDismissal)).all()
    assert (dismissal.key_value, dismissal.action) == ("news@shop.example", None)


def test_a_token_narrowed_to_other_accounts_sees_none(
    mcp: Mcp, user: User, account: int, suggested: int
) -> None:
    narrowed = mcp.verifier.issue(user.id)
    access = mcp.verifier.tokens[narrowed]
    access.claims = {**(access.claims or {}), ACCOUNT_IDS_CLAIM: [account + 1]}

    assert mcp.call(narrowed, "suggestions_list") == {"suggestions": []}
    for tool in ("suggestion_accept", "suggestion_dismiss"):
        assert mcp.error(narrowed, tool, suggestion_id=suggested) == "No such suggestion"
