"""Filter health: suggestions about the user's filters themselves (``docs/requirements/filters.md``,
*Suggestions*, *Filter health*), beside those learned from their triage (``engine``).

- **Turn off** an enabled filter of an enabled rule set, ``UNUSED`` old or more since its last
  edit, that acted on nothing over ``UNUSED`` while its rule set ran: told by the audit trail,
  so only where the instance keeps it that long.
- **Review** a filter whose moves the user took back ``MIN_TAKEN_BACK`` times or more over the
  engine's ``WINDOW``: a move of theirs out of the filter's destination, within
  ``TAKEN_BACK_WITHIN`` of the filter's move of mail from the same sender on the same account.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import Integer, func, select

from mailroom.config.instance_settings import instance_settings
from mailroom.filters.changes import names
from mailroom.models import AuditRecord, Filter, FilterRun, RuleSet

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence
    from datetime import datetime

    from sqlalchemy.orm import Session

    from mailroom.models import SuggestionDismissal, TriageSignal

UNUSED: Final = timedelta(days=90)
TAKEN_BACK_WITHIN: Final = timedelta(days=7)
MIN_TAKEN_BACK: Final = 3


@dataclass(frozen=True, slots=True)
class Live:
    """An enabled filter of an enabled rule set of the user's."""

    id: int
    spec: dict[str, Any]
    updated_at: datetime
    rule_set_id: int
    account_id: int | None
    folder: list[str]

    @property
    def place(self) -> str:
        """Its rule set's folder, its segments joined (none for one on chosen folders)."""
        return "/".join(self.folder)


@dataclass(frozen=True, slots=True)
class Finding:
    """A filter health suggestion, as ``engine.compute`` makes it a proposal."""

    kind: str
    filter: Live
    signals: list[TriageSignal]


def live_filters(db: Session, user_id: int) -> list[Live]:
    rows = db.execute(
        select(
            Filter.id,
            Filter.spec,
            Filter.updated_at,
            RuleSet.id,
            RuleSet.account_id,
            RuleSet.folder,
        )
        .join(RuleSet, RuleSet.id == Filter.rule_set_id)
        .where(
            RuleSet.user_id == user_id,
            RuleSet.kind == "user",
            RuleSet.enabled.is_(True),
            Filter.enabled.is_(True),
        )
    )
    return [Live(*row) for row in rows]


def _actions(node: object) -> Iterable[dict[str, Any]]:
    """The leaves of a filter's action, through its sequences."""
    if not isinstance(node, dict):
        return
    if "seq" in node:
        for each in node.get("seq") or ():
            yield from _actions(each)
    elif "type" in node:
        yield node


def destination(spec: dict[str, Any]) -> list[str] | None:
    """The folder a filter moves mail to, if it does."""
    for leaf in _actions(spec.get("action")):
        folder = (leaf.get("args") or {}).get("folder")
        if leaf.get("type") == "move_to" and isinstance(folder, list) and folder:
            return [str(segment) for segment in folder]
    return None


def _filter_audit() -> Any:  # noqa: ANN401 -- a SQL expression
    return AuditRecord.detail["filter_id"].astext.cast(Integer)


def dismissed(found: Finding, dismissals: Iterable[SuggestionDismissal]) -> bool:
    return any(
        d.key_kind == "filter"
        and d.key_value == str(found.filter.id)
        and (d.action is None or d.action == found.kind)
        for d in dismissals
    )


def unused(db: Session, user_id: int, filters: Sequence[Live], now: datetime) -> list[Finding]:
    """The filters to turn off: none where the audit trail is not kept ``UNUSED``."""
    if instance_settings(db).audit_retention_days < UNUSED.days:
        return []
    since = now - UNUSED
    old = [each for each in filters if each.updated_at <= since]
    if not old:
        return []
    acted = set(
        db.scalars(
            select(_filter_audit())
            .where(
                AuditRecord.user_id == user_id,
                AuditRecord.actor == "filter",
                AuditRecord.at >= since,
                _filter_audit().in_([each.id for each in old]),
            )
            .distinct()
        )
    )
    ran = set(
        db.scalars(
            select(FilterRun.rule_set_id).where(
                FilterRun.rule_set_id.in_({each.rule_set_id for each in old}),
                FilterRun.dry_run.is_(False),
                FilterRun.error.is_(None),
                FilterRun.finished_at >= since,
            )
        )
    )
    return [
        Finding("disable", each, [])
        for each in old
        if each.id not in acted and each.rule_set_id in ran
    ]


def taken_back(
    db: Session,
    user_id: int,
    filters: Sequence[Live],
    signals: Sequence[TriageSignal],
    since: datetime,
) -> list[Finding]:
    """The filters to review: whose moves since ``since`` the user took back often."""
    moving = {each.id: (each, folder) for each in filters if (folder := destination(each.spec))}
    senders = {s.sender for s in signals if s.action == "move" and not s.undone and s.destination}
    if not moving or not senders:
        return []
    moves = db.execute(
        select(
            AuditRecord.at,
            AuditRecord.account_id,
            _filter_audit(),
            AuditRecord.detail["from"].astext,
        )
        .where(
            AuditRecord.user_id == user_id,
            AuditRecord.actor == "filter",
            AuditRecord.result == "ok",
            AuditRecord.at >= since - TAKEN_BACK_WITHIN,
            _filter_audit().in_(list(moving)),
            func.lower(AuditRecord.detail["from"].astext).in_(senders),
        )
        .order_by(AuditRecord.at.desc())
    )
    by_sender: dict[tuple[int, str], list[tuple[datetime, int]]] = defaultdict(list)
    for at, account_id, filter_id, sender in moves:
        if isinstance(sender, str):
            by_sender[(account_id, sender.lower())].append((at, filter_id))
    back: dict[int, dict[str, TriageSignal]] = defaultdict(dict)
    for signal in signals:
        if signal.action != "move" or signal.undone or signal.destination is None:
            continue
        for at, filter_id in by_sender.get((signal.account_id, signal.sender), ()):
            _, folder = moving[filter_id]
            if (
                timedelta(0) <= signal.at - at <= TAKEN_BACK_WITHIN
                and names(signal.folder, folder)
                and not names(signal.destination, folder)
            ):
                back[filter_id][signal.message_id or str(signal.id)] = signal
                break
    return [
        Finding("review", moving[filter_id][0], list(found.values()))
        for filter_id, found in back.items()
        if len(found) >= MIN_TAKEN_BACK
    ]
