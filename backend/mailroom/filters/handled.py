"""Changing what an account keeps the Handled mark as, or the user's list of marks the accounts
following it take the first their server can keep of, and the rule sets that changes the meaning
of: those limited to such an account, or with a filter that matches or sets it.

Specification: ``docs/requirements/filters.md``, *Handled*.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Final, cast, get_args

from pydantic import BaseModel
from sqlalchemy import or_, select

from mailroom.accounts.handled import (
    handled_follows,
    handled_mark,
    handled_marks,
    handled_order,
    handled_pending,
    store_handled_mark,
    store_handled_order,
)
from mailroom.accounts.service import Via, require_account
from mailroom.errors import Refusal, mail_refusal
from mailroom.filters.service import ALL_ACCOUNTS, Accounts, check_mark, has_node
from mailroom.mail import service as mail_service
from mailroom.models import Filter, RuleSet
from mailroom.models.filters import on_chosen_folders, runs_on
from mailroom_core.mail import STAR, HandledKind, HandledMark, MailError, parse_handled

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import Session

    from mailroom.context import AppContext

logger = logging.getLogger(__name__)

_NODES: Final = frozenset({"is_handled", "is_not_handled", "mark_handled", "unmark_handled"})


class HandledRuleSet(BaseModel):
    id: int
    account_id: Accounts
    name: str
    enabled: bool


class HandledSetting(BaseModel):
    mark: str
    """``star``, ``keyword:<name>`` or ``label:<name>``."""
    follows: bool
    """Whether ``mark`` is what the user's list gave the account, rather than their choice."""
    following: str | None
    """What the user's list gives the account now; None when its server could not be asked."""
    kinds: list[HandledKind] | None
    """What the account's server can keep Handled as, the star always; None when it could not be
    asked (the save asks again)."""
    rule_sets: list[HandledRuleSet]
    """The account's rule sets, and those for all accounts, whose meaning follows it, enabled or
    not, oldest first."""


class OrderedAccount(BaseModel):
    account_id: int
    mark: str
    """What it keeps Handled as."""
    next: str | None
    """What the list gives it; None when its server could not be asked, and it keeps ``mark``."""


class HandledOrderSetting(BaseModel):
    order: list[str]
    """One mark of each kind, the first its server can keep given to each account following it."""
    accounts: list[OrderedAccount]
    """The accounts following the list whose mark it changes, or whose server could not be
    asked; none for the list as it is kept."""
    rule_sets: list[HandledRuleSet]
    """The rule sets whose meaning changes with those accounts' marks."""


def handled_setting(
    ctx: AppContext, db: Session, user_id: int, account_id: int, *, via: Via = "web"
) -> HandledSetting:
    """What the account keeps Handled as, whether it follows the user's list and what that gives
    it, what its server can keep it as, and the rule sets it gives their meaning."""
    require_account(ctx, user_id, account_id)
    settle_handled(ctx, db, user_id, [account_id], via=via)
    mark = str(handled_mark(db, user_id, account_id))
    follows = account_id in handled_follows(db, user_id)
    order = handled_order(db, user_id)
    rule_sets = _rule_sets(db, user_id, [account_id])
    db.commit()  # not idle in a transaction while the mailbox answers
    kinds = handled_kinds(ctx, user_id, account_id, via)
    return HandledSetting(
        mark=mark,
        follows=follows,
        following=None if kinds is None else str(_first(order, kinds)),
        kinds=kinds,
        rule_sets=rule_sets,
    )


def handled_kinds(
    ctx: AppContext, user_id: int, account_id: int, via: Via
) -> list[HandledKind] | None:
    """``_kinds``, None when the server cannot be asked."""
    try:
        return _kinds(ctx, user_id, account_id, via)
    except Refusal:
        return None


def change_handled(
    ctx: AppContext,
    db: Session,
    user_id: int,
    account_id: int,
    text: str | None,
    confirmed: list[int],
    *,
    via: Via = "web",
) -> HandledSetting:
    """Keep the account's Handled mark as ``text``, or, ``text`` None, as the first of the user's
    list its server can keep, following the list from then on: ``invalid_argument`` when it is
    none; ``handled_unsupported`` for a keyword on a server that keeps none, or a label off Gmail;
    ``handled_rule_sets`` unless ``confirmed`` names every rule set whose meaning changes
    (``handled_setting``'s). A label there already under another case is taken as it is spelt, as
    Gmail has no two names that differ in case only. Marks already made are left as they are."""
    require_account(ctx, user_id, account_id)
    chosen = None if text is None else _parsed(text)
    order = handled_order(db, user_id)
    db.commit()  # not idle in a transaction while the mailbox answers
    if chosen is None:
        mark = _resolved(ctx, user_id, account_id, order, via)
    else:
        check_mark(ctx, user_id, account_id, chosen, via)
        mark = _spelt(ctx, user_id, account_id, chosen, via)
    follows = chosen is None
    if mark != handled_mark(db, user_id, account_id):
        missing = {one.id for one in _rule_sets(db, user_id, [account_id])} - set(confirmed)
        if missing:
            msg = "Rule sets change their meaning with it: check them again."
            raise Refusal("conflict", "handled_rule_sets", msg)
    store_handled_mark(db, user_id, account_id, mark, follows=follows)
    db.commit()
    logger.info(
        "account_handled_changed",
        extra={
            "event": "account_handled_changed",
            "user_id": user_id,
            "via": via,
            "account_id": account_id,
            "kind": mark.kind,
            "follows": follows,
        },
    )
    return handled_setting(ctx, db, user_id, account_id, via=via)


def follow_handled_order(db: Session, user_id: int, account_id: int) -> HandledMark:
    """Have a new account follow the user's list: the star until its server is first asked
    (``settle_handled``). The caller commits."""
    store_handled_mark(db, user_id, account_id, STAR, follows=True, pending=True)
    return STAR


def settle_handled(
    ctx: AppContext, db: Session, user_id: int, account_ids: Iterable[int], *, via: Via = "web"
) -> None:
    """Give each of ``account_ids`` that waits to be asked (``follow_handled_order``) the first
    mark of the user's list its server can keep; one that still cannot be asked goes on waiting.
    No rule set changes meaning unseen: a new account runs no filters until the user turns them
    on. Never refuses."""
    waiting = handled_pending(db, user_id).intersection(account_ids)
    order = handled_order(db, user_id) if waiting else []
    db.commit()  # not idle in a transaction while the mailboxes answer
    for account_id in sorted(waiting):
        try:
            mark = _resolved(ctx, user_id, account_id, order, via)
        except Refusal:
            continue
        store_handled_mark(db, user_id, account_id, mark, follows=True)
        db.commit()


def handled_order_setting(db: Session, user_id: int) -> HandledOrderSetting:
    """The user's list of Handled marks."""
    order = handled_order(db, user_id)
    return HandledOrderSetting(order=[str(mark) for mark in order], accounts=[], rule_sets=[])


def planned_handled_order(
    ctx: AppContext, db: Session, user_id: int, texts: list[str], *, via: Via = "web"
) -> HandledOrderSetting:
    """What keeping ``texts`` as the user's list would change, as ``change_handled_order`` would
    keep it: ``invalid_argument`` unless it is one mark of each kind."""
    order = _parsed_order(texts)
    accounts, _ = _plan(ctx, db, user_id, order, via)
    return _order_setting(db, user_id, order, accounts)


def change_handled_order(
    ctx: AppContext,
    db: Session,
    user_id: int,
    texts: list[str],
    confirmed: list[int],
    *,
    via: Via = "web",
) -> HandledOrderSetting:
    """Keep ``texts`` as the user's list, and give each account following it the first mark its
    server can keep: one whose server cannot be asked keeps its mark. ``invalid_argument`` unless
    it is one mark of each kind; ``handled_rule_sets`` unless ``confirmed`` names every rule set
    whose meaning changes (``planned_handled_order``'s)."""
    order = _parsed_order(texts)
    accounts, marks = _plan(ctx, db, user_id, order, via)
    setting = _order_setting(db, user_id, order, accounts)
    if {one.id for one in setting.rule_sets} - set(confirmed):
        msg = "Rule sets change their meaning with it: check them again."
        raise Refusal("conflict", "handled_rule_sets", msg)
    store_handled_order(db, user_id, order)
    for account_id, mark in marks.items():
        store_handled_mark(db, user_id, account_id, mark, follows=True)
    db.commit()
    logger.info(
        "handled_order_changed",
        extra={
            "event": "handled_order_changed",
            "user_id": user_id,
            "via": via,
            "order": [mark.kind for mark in order],
            "changed": len(marks),
        },
    )
    return setting


def _plan(
    ctx: AppContext, db: Session, user_id: int, order: list[HandledMark], via: Via
) -> tuple[list[OrderedAccount], dict[int, HandledMark]]:
    """The accounts following the list that ``order`` changes or cannot reach, and the new mark
    of each it changes."""
    following = sorted(handled_follows(db, user_id))
    current = handled_marks(db, user_id)
    db.commit()  # not idle in a transaction while the mailboxes answer
    accounts: list[OrderedAccount] = []
    marks: dict[int, HandledMark] = {}
    for account_id in following:
        mark = current.get(account_id, STAR)
        try:
            planned = _resolved(ctx, user_id, account_id, order, via)
        except Refusal:
            accounts.append(OrderedAccount(account_id=account_id, mark=str(mark), next=None))
            continue
        if planned != mark:
            marks[account_id] = planned
            accounts.append(
                OrderedAccount(account_id=account_id, mark=str(mark), next=str(planned))
            )
    return accounts, marks


def _order_setting(
    db: Session, user_id: int, order: list[HandledMark], accounts: list[OrderedAccount]
) -> HandledOrderSetting:
    changed = [account.account_id for account in accounts if account.next is not None]
    return HandledOrderSetting(
        order=[str(mark) for mark in order],
        accounts=accounts,
        rule_sets=_rule_sets(db, user_id, changed) if changed else [],
    )


def _parsed_order(texts: list[str]) -> list[HandledMark]:
    order = [_parsed(text) for text in texts]
    if sorted(mark.kind for mark in order) != sorted(get_args(HandledKind)):
        msg = "The list is one star, one keyword and one label, in any order."
        raise Refusal("invalid", "invalid_argument", msg)
    return order


def _kinds(ctx: AppContext, user_id: int, account_id: int, via: Via) -> list[HandledKind]:
    """What the account's server can keep Handled as (``check_mark``'s rules): a label on Gmail,
    a keyword where keywords are kept, the star everywhere."""
    if mail_service.gmail(ctx, user_id, account_id, via=via):
        return ["star", "label"]
    kept = mail_service.keywords(ctx, user_id, account_id, via=via)
    return ["star", "keyword"] if kept else ["star"]


def _first(order: list[HandledMark], kinds: list[HandledKind]) -> HandledMark:
    return next((mark for mark in order if mark.kind in kinds), STAR)


def _resolved(
    ctx: AppContext, user_id: int, account_id: int, order: list[HandledMark], via: Via
) -> HandledMark:
    """The first mark of ``order`` the account's server can keep, a label as it is spelt there."""
    mark = _first(order, _kinds(ctx, user_id, account_id, via))
    return _spelt(ctx, user_id, account_id, mark, via)


def _spelt(
    ctx: AppContext, user_id: int, account_id: int, mark: HandledMark, via: Via
) -> HandledMark:
    if mark.kind != "label":
        return mark
    listed = mail_service.folders(
        ctx, user_id, account_id, counts=False, every=True, tags=True, via=via
    )
    return _as_spelt(mark, [folder.path for folder in listed])


def _parsed(text: str) -> HandledMark:
    try:
        return parse_handled(text)
    except MailError as error:
        raise mail_refusal(error.code, error.message) from None


def _as_spelt(mark: HandledMark, paths: list[str]) -> HandledMark:
    if mark.name in paths:
        return mark
    same = (path for path in paths if path.casefold() == mark.name.casefold())
    path = next(same, None)
    return mark if path is None else _parsed(f"label:{path}")


def _rule_sets(db: Session, user_id: int, account_ids: list[int]) -> list[HandledRuleSet]:
    """Those of ``account_ids`` and those for all accounts whose meaning follows Handled."""
    rows = db.scalars(
        select(RuleSet)
        .where(
            RuleSet.user_id == user_id,
            RuleSet.kind == "user",
            or_(RuleSet.account_id.in_(account_ids), RuleSet.account_id.is_(None)),
        )
        .order_by(RuleSet.id)
    ).all()
    specs = db.execute(
        select(Filter.rule_set_id, Filter.spec).where(
            Filter.rule_set_id.in_([row.id for row in rows])
        )
    )
    using = {rule_set_id for rule_set_id, spec in specs if has_node(spec, _NODES)}
    return [
        HandledRuleSet(
            id=row.id,
            account_id=ALL_ACCOUNTS if row.account_id is None else row.account_id,
            name=row.name,
            enabled=row.enabled,
        )
        for row in rows
        if (row.marker == "handled" or row.id in using)
        and (
            not on_chosen_folders(row)
            or not cast("frozenset[int]", runs_on(row)).isdisjoint(account_ids)
        )
    ]
