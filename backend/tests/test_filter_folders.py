"""The rule sets and filters that name a folder, and their rewrite after a rename
(``mailroom.filters.folders``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from mailroom.auth.users import create_user
from mailroom.filters.folders import (
    Rewritten,
    RuleSetRef,
    naming_rule_sets,
    rewrite_folder,
    rewritten_spec,
    under,
)
from mailroom.models import Filter, RuleSet, RuleSetFolder
from tests.conftest import PASSWORD

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from mailroom.models import User

FROM_SHOP = {"type": "from_contains", "args": {"addr": "shop"}}


def move_to(*folder: str) -> dict[str, Any]:
    return {"type": "move_to", "args": {"folder": list(folder)}}


def spec(action: dict[str, Any]) -> dict[str, Any]:
    return {"criterion": FROM_SHOP, "action": action}


def test_under_matches_the_folder_and_below_and_inbox_in_any_case() -> None:
    assert under(["Projects"], ["Projects"])
    assert under(["Projects", "2026"], ["Projects"])
    assert not under(["Projects2"], ["Projects"])
    assert not under(["Projects"], ["Projects", "2026"])
    assert not under(["projects"], ["Projects"])
    assert under(["inbox", "Lists"], ["INBOX", "Lists"])
    assert not under(["Lists", "inbox"], ["Lists", "INBOX"])
    assert not under(["Projects"], [])


def test_the_rewritten_spec_moves_every_path_under_the_folder_at_any_depth() -> None:
    nested = {
        "criterion": {"and": [FROM_SHOP, {"type": "folder_like", "args": {"folder": ["Old"]}}]},
        "action": {
            "seq": [
                move_to("Old"),
                {"seq": [move_to("Old", "Deep"), {"type": "trash", "args": {"folder": ["Old"]}}]},
                move_to("Older"),
                {"type": "trash", "args": {"folder": None}},
                {"type": "trash", "args": {}},
                {"type": "star"},
            ]
        },
    }
    original = repr(nested)
    rewritten = rewritten_spec(nested, ["Old"], ["New", "Place"])
    assert rewritten == {
        # Not an action: only move_to and trash hold paths.
        "criterion": {"and": [FROM_SHOP, {"type": "folder_like", "args": {"folder": ["Old"]}}]},
        "action": {
            "seq": [
                move_to("New", "Place"),
                {
                    "seq": [
                        move_to("New", "Place", "Deep"),
                        {"type": "trash", "args": {"folder": ["New", "Place"]}},
                    ]
                },
                move_to("Older"),
                {"type": "trash", "args": {"folder": None}},
                {"type": "trash", "args": {}},
                {"type": "star"},
            ]
        },
    }
    assert repr(nested) == original
    assert rewritten_spec(spec(move_to("Elsewhere")), ["Old"], ["New"]) == spec(
        move_to("Elsewhere")
    )


def add_rule_set(
    db: Session,
    user: User,
    folder: list[str],
    *filters: dict[str, Any],
    account_id: int | None = 1,
    enabled: bool = False,
    name: str = "rules",
) -> RuleSet:
    rule_set = RuleSet(
        user_id=user.id,
        account_id=account_id,
        folder=folder,
        name=name,
        trigger="manual",
        enabled=enabled,
    )
    db.add(rule_set)
    db.flush()
    for position, filter_spec in enumerate(filters):
        db.add(Filter(rule_set_id=rule_set.id, position=position, name="f", spec=filter_spec))
    db.commit()
    return rule_set


def test_naming_rule_sets_finds_a_rule_set_by_its_folder_or_a_filter_s(
    db_session: Session, user: User
) -> None:
    on_it = add_rule_set(db_session, user, ["Projects"], name="on it")
    below = add_rule_set(db_session, user, ["Projects", "2026"], enabled=True, name="below")
    moving = add_rule_set(
        db_session, user, ["INBOX"], spec({"seq": [move_to("Projects", "x")]}), name="moving"
    )
    add_rule_set(db_session, user, ["INBOX"], spec(move_to("Projects2")), name="other folder")
    add_rule_set(db_session, user, ["Projects"], account_id=2, name="other account")
    every = add_rule_set(
        db_session, user, ["INBOX"], spec(move_to("Projects")), account_id=None, name="every"
    )
    bob = create_user(db_session, "bob", PASSWORD)
    add_rule_set(db_session, bob, ["Projects"], name="bob's")
    # A rule set for all accounts names the folder on each of them.
    assert naming_rule_sets(db_session, user.id, 1, ["Projects"]) == [
        RuleSetRef(on_it.id, "on it", on_it.account_id),
        RuleSetRef(below.id, "below", below.account_id),
        RuleSetRef(moving.id, "moving", moving.account_id),
        RuleSetRef(every.id, "every", every.account_id),
    ]
    assert naming_rule_sets(db_session, user.id, 1, ["Projects", "2026"]) == [
        RuleSetRef(below.id, "below", below.account_id)
    ]
    assert naming_rule_sets(db_session, user.id, 1, ["Nowhere"]) == []


def test_rewrite_folder_rewrites_this_account_s_rule_sets_and_filters_only(
    db_session: Session, user: User
) -> None:
    enabled = add_rule_set(db_session, user, ["Old"], enabled=True)
    below = add_rule_set(db_session, user, ["Old", "Sub"], spec(move_to("Elsewhere")))
    mover = add_rule_set(
        db_session, user, ["INBOX"], spec(move_to("Keep")), spec({"seq": [move_to("Old", "Sub")]})
    )
    untouched = add_rule_set(db_session, user, ["Older"], spec(move_to("Older")))
    home = add_rule_set(db_session, user, ["Old"], spec(move_to("Old")), account_id=2)
    every = add_rule_set(db_session, user, ["INBOX"], spec(move_to("Old")), account_id=None)
    bob = create_user(db_session, "bob", PASSWORD)
    bobs = add_rule_set(db_session, bob, ["Old"], spec(move_to("Old")))
    [keep, moving] = db_session.query(Filter).filter_by(rule_set_id=mover.id).order_by(Filter.id)

    assert rewrite_folder(db_session, user.id, 1, ["Old"], ["Archive", "New"]) == Rewritten(
        rule_sets=[enabled.id, below.id, mover.id], filters=[moving.id], all_accounts=[every.id]
    )
    db_session.expire_all()
    assert enabled.folder == ["Archive", "New"]
    assert enabled.enabled is True
    assert below.folder == ["Archive", "New", "Sub"]
    assert moving.spec == spec({"seq": [move_to("Archive", "New", "Sub")]})
    assert keep.spec == spec(move_to("Keep"))
    assert untouched.folder == ["Older"]
    assert (home.folder, bobs.folder) == (["Old"], ["Old"])
    home_filter = db_session.query(Filter).filter_by(rule_set_id=home.id).one()
    assert home_filter.spec == spec(move_to("Old"))
    # Reported, not rewritten: the other accounts may keep their Old.
    every_filter = db_session.query(Filter).filter_by(rule_set_id=every.id).one()
    assert every_filter.spec == spec(move_to("Old"))
    assert rewrite_folder(db_session, user.id, 1, ["Gone"], ["New"]) == Rewritten([], [], [])


def test_a_rule_set_on_chosen_folders_names_and_follows_each_of_them(
    db_session: Session, user: User
) -> None:
    chosen = add_rule_set(db_session, user, [], spec(move_to("Old")), account_id=None)
    chosen.chosen = [
        RuleSetFolder(account_id=1, folder=["Old", "Sub"]),
        RuleSetFolder(account_id=1, folder=["Kept"]),
        RuleSetFolder(account_id=2, folder=["Old"]),
    ]
    db_session.commit()
    ref = RuleSetRef(chosen.id, "rules", None)
    # Its folders hold a delete back, as its filters' moves do.
    assert naming_rule_sets(db_session, user.id, 1, ["Old"]) == [ref]
    assert naming_rule_sets(db_session, user.id, 1, ["Kept"]) == [ref]
    assert naming_rule_sets(db_session, user.id, 3, ["Kept"]) == []

    # A rename follows its folder of the account, not the other account's; its filters' paths
    # stay as an all-accounts rule set's do, reported.
    assert rewrite_folder(db_session, user.id, 1, ["Old"], ["New"]) == Rewritten(
        rule_sets=[chosen.id], filters=[], all_accounts=[chosen.id]
    )
    db_session.expire_all()
    assert [(row.account_id, row.folder) for row in chosen.chosen] == [
        (1, ["Kept"]),
        (1, ["New", "Sub"]),
        (2, ["Old"]),
    ]
    assert chosen.folder == []

    # A rename onto a folder it chose already keeps that one once.
    rewrite_folder(db_session, user.id, 1, ["New", "Sub"], ["Kept"])
    db_session.expire_all()
    assert [(row.account_id, row.folder) for row in chosen.chosen] == [(1, ["Kept"]), (2, ["Old"])]


def to_account(account: int, *folder: str) -> dict[str, Any]:
    return {"type": "move_to_account", "args": {"account": account, "folder": list(folder)}}


def test_a_move_to_another_account_names_that_accounts_folder(
    db_session: Session, user: User
) -> None:
    """Account 2's rule set moving to account 1's Projects holds that folder's delete back, not
    account 2's own Projects."""
    moving = add_rule_set(
        db_session, user, ["INBOX"], spec(to_account(1, "Projects", "x")), account_id=2
    )
    add_rule_set(db_session, user, ["INBOX"], spec(to_account(3, "Projects")), account_id=2)
    assert naming_rule_sets(db_session, user.id, 1, ["Projects"]) == [
        RuleSetRef(moving.id, "rules", moving.account_id)
    ]
    assert naming_rule_sets(db_session, user.id, 2, ["Projects"]) == []
    assert rewritten_spec(spec(to_account(1, "Old")), ["Old"], ["New"]) == spec(
        to_account(1, "Old")
    )


def test_a_rename_rewrites_the_moves_to_it_from_other_accounts(
    db_session: Session, user: User
) -> None:
    other = add_rule_set(
        db_session,
        user,
        ["INBOX"],
        spec({"seq": [to_account(1, "Old", "Sub"), move_to("Old")]}),
        account_id=2,
        enabled=True,
    )
    elsewhere = add_rule_set(db_session, user, ["INBOX"], spec(to_account(3, "Old")), account_id=2)
    [moving] = db_session.query(Filter).filter_by(rule_set_id=other.id)

    rewritten = rewrite_folder(db_session, user.id, 1, ["Old"], ["New"])
    assert rewritten == Rewritten(rule_sets=[other.id], filters=[moving.id], all_accounts=[])
    db_session.expire_all()
    # Account 2's own Old stays: only the move to account 1 follows the rename.
    assert moving.spec == spec({"seq": [to_account(1, "New", "Sub"), move_to("Old")]})
    assert other.enabled is True
    elsewhere_filter = db_session.query(Filter).filter_by(rule_set_id=elsewhere.id).one()
    assert elsewhere_filter.spec == spec(to_account(3, "Old"))
