"""The user's filter suggestions for the API and MCP: listed, accepted into a filter, dismissed
(``docs/requirements/filters.md``, *Suggestions*). Accepting goes through the filters' service as
a typed filter does, with its checks; an agent's only into a disabled rule set."""

from __future__ import annotations

import contextlib
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel
from sqlalchemy import func, select, update

from mailroom.errors import Refusal
from mailroom.filters import service as filters
from mailroom.filters.changes import names
from mailroom.filters.service import FilterFields, FilterPatch, RuleSetFields
from mailroom.models import (
    Filter,
    FilterSuggestion,
    MailIndexFolder,
    MailIndexMessage,
    RuleSet,
    SuggestionDismissal,
)
from mailroom.suggestions.engine import action_spec
from mailroom_core import mail as core
from mailroom_core.mail import MessageRef

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext

NAME_MAX = 200


class Evidence(BaseModel):
    at: datetime
    sender: str
    folder: str
    """Where the user put it, or where it was acted on."""
    ref: str | None
    """The message where the mail index holds it now, else null."""


class SuggestionOut(BaseModel):
    id: int
    kind: Literal["new", "extend", "disable", "review"]
    account_id: int | None
    folder: str
    """The folder its filter runs on, as the server names it."""
    filter_id: int | None
    """The filter an ``extend``, ``disable`` or ``review`` is about; an accepted one's filter."""
    filter_name: str | None
    rule_set_id: int | None
    """The rule set of ``filter_id``'s filter."""
    folder_path: list[str] | None
    """``folder`` as the account's listing splits it: in one suggestion read alone, else null."""
    keys: list[dict[str, str]]
    """``{"kind": "list" | "from" | "domain", "value"}``."""
    action: str
    """``move``, ``trash``, ``junk``, ``star``, ``handled``; ``disable`` or ``review``."""
    destination: str | None
    spec: dict[str, Any] | None
    name: str
    """A name for the filter it makes."""
    agree: int
    disagree: int
    matching_now: int
    first_at: datetime | None
    last_at: datetime | None
    evidence: list[Evidence]
    offered: bool


@dataclass(frozen=True, slots=True)
class _Taken:
    """What a suggestion's row says, read before its session lets its connection go."""

    id: int
    kind: str
    account_id: int | None
    folder: str
    action: str
    destination: str | None
    spec: dict[str, Any] | None
    keys: list[dict[str, str]]
    filter_id: int | None

    @classmethod
    def of(cls, row: FilterSuggestion) -> _Taken:
        return cls(
            row.id,
            row.kind,
            row.account_id,
            row.folder,
            row.action,
            row.destination,
            row.spec,
            row.keys,
            row.filter_id,
        )


class Accepted(BaseModel):
    rule_set_id: int
    filter_id: int


def _not_found() -> Refusal:
    return Refusal("not_found", "suggestion_not_found", "No such suggestion")


def _name(row: FilterSuggestion | _Taken) -> str:
    keys = row.keys
    if not keys:
        return "Suggested filter"
    if len(keys) > 1:
        return f"Mail from {len(keys)} senders"[:NAME_MAX]
    key = keys[0]
    if key["kind"] == "list":
        return f"List {key['value']}"[:NAME_MAX]
    return f"Mail from {key['value']}"[:NAME_MAX]


type _Refs = dict[tuple[int, str], str]


def _refs(db: Session, user_id: int, message_ids: Sequence[str]) -> _Refs:
    """A ref of each message the mail index holds, by its account and Message-ID."""
    if not message_ids:
        return {}
    rows = db.execute(
        select(
            MailIndexMessage.message_id,
            MailIndexMessage.uid,
            MailIndexFolder.account_id,
            MailIndexFolder.path,
            MailIndexFolder.uid_validity,
        )
        .join(MailIndexFolder, MailIndexFolder.id == MailIndexMessage.folder_id)
        .where(
            MailIndexMessage.user_id == user_id,
            MailIndexMessage.message_id.in_(message_ids),
            MailIndexFolder.uid_validity.is_not(None),
        )
    )
    return {
        (account, message_id): core.format_ref(MessageRef(account, path, validity, uid))
        for message_id, uid, account, path, validity in rows
        if message_id is not None and validity is not None
    }


def _filters(db: Session, ids: Sequence[int]) -> dict[int, tuple[str, int]]:
    """Each filter's name and rule set, by id."""
    if not ids:
        return {}
    rows = db.execute(select(Filter.id, Filter.name, Filter.rule_set_id).where(Filter.id.in_(ids)))
    return {id_: (name, rule_set_id) for id_, name, rule_set_id in rows}


def _ref(row: FilterSuggestion, refs: _Refs, message_id: str | None) -> str | None:
    """The ref of an evidence message in the suggestion's account (any of the user's for one on
    every account's INBOX, which only a reach of every account reads)."""
    if not message_id:
        return None
    if row.account_id is not None:
        return refs.get((row.account_id, message_id))
    return next((ref for (_, held), ref in sorted(refs.items()) if held == message_id), None)


def _out(
    row: FilterSuggestion, refs: _Refs, filters_of: dict[int, tuple[str, int]]
) -> SuggestionOut:
    filter_ = filters_of.get(row.filter_id) if row.filter_id is not None else None
    return SuggestionOut(
        id=row.id,
        kind=row.kind,  # type: ignore[arg-type]
        account_id=row.account_id,
        folder=row.folder,
        filter_id=row.filter_id,
        filter_name=filter_[0] if filter_ is not None else None,
        rule_set_id=filter_[1] if filter_ is not None else None,
        folder_path=None,
        keys=row.keys,
        action=row.action,
        destination=row.destination,
        spec=row.spec,
        name=_name(row),
        agree=row.agree,
        disagree=row.disagree,
        matching_now=row.matching_now,
        first_at=row.first_at,
        last_at=row.last_at,
        evidence=[
            Evidence(
                at=item["at"],
                sender=item["sender"],
                folder=item["folder"],
                ref=_ref(row, refs, item.get("message_id")),
            )
            for item in row.evidence
        ],
        offered=row.offered_at is not None,
    )


def _outs(db: Session, user_id: int, rows: Sequence[FilterSuggestion]) -> list[SuggestionOut]:
    message_ids = sorted(
        {item["message_id"] for row in rows for item in row.evidence if item.get("message_id")}
    )
    refs = _refs(db, user_id, message_ids)
    ids = [row.filter_id for row in rows if row.filter_id is not None]
    filters_of = _filters(db, ids)
    return [_out(row, refs, filters_of) for row in rows]


def suggestions(
    db: Session, user_id: int, accounts: Sequence[int] | None = None
) -> list[SuggestionOut]:
    """The user's open suggestions, best supported first; ``accounts``: only those of these
    accounts (a token's reach)."""
    query = select(FilterSuggestion).where(
        FilterSuggestion.user_id == user_id, FilterSuggestion.status == "open"
    )
    if accounts is not None:
        query = query.where(FilterSuggestion.account_id.in_(accounts))
    rows = db.scalars(
        query.order_by(
            FilterSuggestion.agree.desc(), FilterSuggestion.last_at.desc(), FilterSuggestion.id
        )
    ).all()
    return _outs(db, user_id, rows)


def _owned(
    db: Session,
    user_id: int,
    suggestion_id: int,
    accounts: Sequence[int] | None = None,
    *,
    open_only: bool = True,
) -> FilterSuggestion:
    """The user's suggestion; ``accounts``: only one of these accounts (a token's reach)."""
    row = db.scalar(
        select(FilterSuggestion).where(
            FilterSuggestion.id == suggestion_id, FilterSuggestion.user_id == user_id
        )
    )
    if row is None or (open_only and row.status != "open"):
        raise _not_found()
    if accounts is not None and row.account_id not in accounts:
        raise _not_found()
    return row


def suggestion(ctx: AppContext, db: Session, user_id: int, suggestion_id: int) -> SuggestionOut:
    """One open suggestion within the caller's reach, its folder and a move's folder split as the
    account's server names them."""
    row = _owned(db, user_id, suggestion_id, ctx.reach.account_ids)
    out = _outs(db, user_id, [row])[0]
    taken = _Taken.of(row)
    db.rollback()  # the listing below takes a connection of its own: this one goes back first
    if taken.account_id is not None and taken.kind == "new":
        listed = filters.account_folders(ctx, user_id, taken.account_id)
        out.folder_path = _segments(listed, taken.folder)
        if taken.spec is not None:
            out.spec = _resolved(taken, listed)
    return out


def _segments(listed: Sequence[Sequence[str]], path: str) -> list[str]:
    for segments in listed:
        if names(path, segments):
            return list(segments)
    raise Refusal("not_found", "mailbox_missing", "That folder is not there any more.")


def _resolved(row: _Taken, listed: Sequence[Sequence[str]]) -> dict[str, Any]:
    """The suggestion's spec, its move's folder split as the account's ``listed`` has it."""
    spec = dict(row.spec or {})
    if row.action == "move" and row.destination is not None:
        spec["action"] = action_spec("move", _segments(listed, row.destination))
    return spec


def accept(
    ctx: AppContext,
    db: Session,
    user_id: int,
    suggestion_id: int,
    rule_set_id: int | None,
    *,
    via: Via,
    disabled_only: bool,
) -> Accepted:
    """Do what the suggestion proposes, as the user's word: a ``new`` one's filter added to the
    rule set (one on its folder), or to a new disabled *Automatic* rule set there; an ``extend``
    one's senders added to its filter; a ``disable`` one's filter turned off. With
    ``disabled_only`` (an agent), only on a disabled rule set."""
    row = _Taken.of(_owned(db, user_id, suggestion_id, ctx.reach.account_ids))
    if row.kind == "review" or row.account_id is None:
        raise Refusal("invalid", "not_acceptable", "This suggestion is only to look at.")
    if row.kind in ("extend", "disable"):
        if row.filter_id is None:
            raise _not_found()
        if row.kind == "disable":
            patch = FilterPatch(enabled=False)
        else:
            patch = FilterPatch(spec=_extended(db, user_id, row))
        db.rollback()  # the accounts take connections of their own
        done = filters.change_filter(
            ctx, db, user_id, row.filter_id, patch, disabled_only=disabled_only, via=via
        )
        rule_set = done.rule_set_id
        filter_id = done.id
    else:
        rule_set, filter_id = _add(ctx, db, user_id, row, rule_set_id, via, disabled_only)
    # By id, whatever a refresh did meanwhile: the filter is there either way.
    db.execute(
        update(FilterSuggestion)
        .where(FilterSuggestion.id == suggestion_id, FilterSuggestion.user_id == user_id)
        .values(status="accepted", filter_id=filter_id, updated_at=func.now())
    )
    db.commit()
    return Accepted(rule_set_id=rule_set, filter_id=filter_id)


def _extended(db: Session, user_id: int, row: _Taken) -> dict[str, Any]:
    """The filter's spec as it is now, with the suggestion's senders added to its list; refused
    when the filter no longer matches a sender list or now does something else."""
    spec = db.scalar(
        select(Filter.spec)
        .join(RuleSet, RuleSet.id == Filter.rule_set_id)
        .where(Filter.id == row.filter_id, RuleSet.user_id == user_id)
    )
    if spec is None:
        raise _not_found()
    leaf = spec.get("criterion") or {}
    if leaf.get("type") != "from_is_any" or spec.get("action") != (row.spec or {}).get("action"):
        raise Refusal("conflict", "filter_changed", "That filter has changed since: look again.")
    addrs = sorted({*leaf["args"]["addrs"], *(key["value"] for key in row.keys)})
    return {**spec, "criterion": {"type": "from_is_any", "args": {"addrs": addrs}}}


def _add(
    ctx: AppContext,
    db: Session,
    user_id: int,
    row: _Taken,
    rule_set_id: int | None,
    via: Via,
    disabled_only: bool,
) -> tuple[int, int]:
    """A ``new`` suggestion's filter added to the rule set, or to a new disabled *Automatic* one
    on its folder (removed again if the filter is refused); the rule set's id and the filter's."""
    if row.account_id is None:
        raise Refusal("invalid", "not_acceptable", "This suggestion is only to look at.")
    if rule_set_id is not None:
        _check_rule_set(db, user_id, rule_set_id, row)
    db.rollback()  # the accounts and the listing take connections of their own
    listed = filters.account_folders(ctx, user_id, row.account_id)
    spec = _resolved(row, listed)
    made = rule_set_id is None
    if rule_set_id is None:
        fields = RuleSetFields(
            name=_name(row),
            folder=_segments(listed, row.folder),
            trigger="automatic",
            enabled=False,
        )
        rule_set_id = filters.add_rule_set(ctx, db, user_id, row.account_id, fields, via=via).id
        db.rollback()
    try:
        added = filters.add_filter(
            ctx,
            db,
            user_id,
            rule_set_id,
            FilterFields(name=_name(row), spec=spec),
            disabled_only=disabled_only,
            via=via,
        )
    except Exception:
        if made:
            db.rollback()
            # The filter's failure is the one to answer, even if this fails too.
            with contextlib.suppress(Exception):
                filters.remove_rule_set(ctx, db, user_id, rule_set_id, via=via)
        raise
    return rule_set_id, added.id


def _check_rule_set(db: Session, user_id: int, rule_set_id: int, row: _Taken) -> None:
    rule_set = db.scalar(
        select(RuleSet).where(RuleSet.id == rule_set_id, RuleSet.user_id == user_id)
    )
    if rule_set is None:
        raise Refusal("not_found", "rule_set_not_found", "No such rule set")
    runs_here = rule_set.account_id == row.account_id or (
        rule_set.account_id is None and row.folder.upper() == "INBOX"
    )
    if not runs_here or not rule_set.folder or not names(row.folder, rule_set.folder):
        msg = "That rule set does not run on the suggestion's folder."
        raise Refusal("invalid", "wrong_rule_set", msg)


def accepted(db: Session, user_id: int, suggestion_id: int, filter_id: int) -> None:
    """The web's filter editor added the suggestion's filter itself, in a rule set on its folder:
    mark it accepted."""
    row = _owned(db, user_id, suggestion_id)
    rule_set_id = db.scalar(
        select(Filter.rule_set_id)
        .join(RuleSet, RuleSet.id == Filter.rule_set_id)
        .where(Filter.id == filter_id, RuleSet.user_id == user_id)
    )
    if rule_set_id is None:
        raise Refusal("not_found", "filter_not_found", "No such filter")
    _check_rule_set(db, user_id, rule_set_id, _Taken.of(row))
    row.status = "accepted"
    row.filter_id = filter_id
    row.updated_at = func.now()
    db.commit()


def dismiss(
    db: Session,
    user_id: int,
    suggestion_id: int,
    accounts: Sequence[int] | None = None,
    *,
    every_action: bool = False,
) -> None:
    """Remember the suggestion's keys (or its filter) for its action, or with ``every_action``
    for every one, and drop it; ``accounts`` as ``suggestions``."""
    row = _owned(db, user_id, suggestion_id, accounts)
    if row.kind in ("disable", "review"):
        keys = [("filter", str(row.filter_id))]
    else:
        keys = [(key["kind"], key["value"]) for key in row.keys]
    for kind, value in keys:
        db.add(
            SuggestionDismissal(
                user_id=user_id,
                account_id=row.account_id,
                folder=row.folder,
                key_kind=kind,
                key_value=value,
                action=None if every_action else row.action,
                destination=None if every_action else row.destination,
            )
        )
    db.delete(row)
    db.commit()


def offered(db: Session, user_id: int, suggestion_id: int) -> bool:
    """Claim the toast's offer of it, once: whether this call was the first (the browser that
    offers it; another tab's call then finds it taken)."""
    _owned(db, user_id, suggestion_id)
    claimed = db.execute(
        update(FilterSuggestion)
        .where(FilterSuggestion.id == suggestion_id, FilterSuggestion.offered_at.is_(None))
        .values(offered_at=func.now())
        .returning(FilterSuggestion.id)
    ).first()
    db.commit()
    return claimed is not None
