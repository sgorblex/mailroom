"""Which automatic rule sets a change in their folder concerns: what
``mailroom.worker.tasks.wake_rule_sets`` queues runs of.

Mail arriving concerns every one. A mark concerns a rule set only when it can bring one of its
enabled filters, limited to the rule set's marker, a match it did not have: setting one where the
marker or a criterion asks for it, clearing one where a criterion asks for its absence (a ``not``
turns the one into the other); a mark of unknown kind, one whose marker or a criterion reads any
mark. Mute rule sets follow arrivals only.

Specification: ``docs/requirements/filters.md`` (*Automatic rule sets*).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from mailroom_core.filters import Flag
from mailroom_core.mail import holds_handled

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from mailroom.models import RuleSet
    from mailroom_core.mail import HandledMark

type Spec = Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class Marks:
    """Marks that changed on messages of a folder."""

    flags: frozenset[str] = frozenset()
    r"""System flags (``\Seen``) and keywords, in any case."""
    labels: frozenset[str] = frozenset()
    """Gmail labels."""
    handled: bool = False
    """The Handled mark, whatever the account keeps it as; what it is kept as may be given in
    ``flags`` or ``labels`` instead."""


@dataclass(frozen=True, slots=True)
class FolderChange:
    """What happened to mail in a folder."""

    arrived: bool = False
    marked: Marks = Marks()
    """Set on messages already there."""
    cleared: Marks = Marks()
    """Taken off messages still there."""
    some_mark: bool = False
    """A mark of some kind changed, set or cleared, which one unknown."""


ARRIVED: Final = FolderChange(arrived=True)
SOME_MARK: Final = FolderChange(some_mark=True)


@dataclass(frozen=True, slots=True)
class Cause:
    """The run whose actions made a change."""

    run_id: int | None
    """None when its row is gone."""
    rule_set_id: int
    """Never woken by it."""
    depth: int


MAX_DEPTH: Final = 5
"""The depth of the last run a chain of runs waking one another reaches: it wakes none."""
MARK_WAIT: Final = timedelta(seconds=10)
"""How long a mark waits before it starts a run, so that it can be undone."""

_SEEN: Final = "SEEN"
_FLAGGED: Final = "FLAGGED"
_TO_SORT: Final = "TO_SORT"
_HANDLED: Final = "handled"
_READS: Final[dict[str, tuple[str, bool]]] = {
    "is_read": (_SEEN, True),
    "is_unread": (_SEEN, False),
    "is_starred": (_FLAGGED, True),
    "is_unstarred": (_FLAGGED, False),
    "is_answered": ("ANSWERED", True),
    "is_unanswered": ("ANSWERED", False),
    "is_to_sort": (_TO_SORT, True),
    "is_not_to_sort": (_TO_SORT, False),
    "is_handled": (_HANDLED, True),
    "is_not_handled": (_HANDLED, False),
}
"""The criteria that read one mark: which (a ``Flag``'s name, or Handled), and whether they ask
for it or for its absence. ``has_flag`` and ``lacks_flag`` name theirs."""
_MARKERS: Final[dict[str, str]] = {"starred": _FLAGGED, "handled": _HANDLED}


class _Every(frozenset[str]):
    """Holds every mark."""

    def __contains__(self, _name: object) -> bool:
        return True


_ANY: Final = _Every()


def concerns(
    change: FolderChange, rule_set: RuleSet, specs: Iterable[Spec], handled: HandledMark
) -> bool:
    """Whether ``change`` concerns ``rule_set``, whose enabled filters are ``specs``, on an
    account that keeps Handled as ``handled``."""
    if change.arrived:
        return True
    if rule_set.kind != "user":
        return False
    marked, cleared = _names(change.marked, handled), _names(change.cleared, handled)
    criteria = [spec.get("criterion") for spec in specs]
    if not criteria:
        return False  # nothing to run
    marker = _MARKERS.get(rule_set.marker)
    if marker is not None and (marker in marked or change.some_mark):
        return True
    if change.some_mark:
        return any(_asks(criterion, _ANY, _ANY) for criterion in criteria)
    return any(_asks(criterion, marked, cleared) for criterion in criteria)


def _names(marks: Marks, handled: HandledMark) -> frozenset[str]:
    """``marks`` as ``_READS`` names them: one that is what the account keeps Handled as is both."""
    flags = {flag.lower() for flag in marks.flags}
    if marks.handled and handled.kind != "label":
        star = Flag.FLAGGED.value.flagname.decode()
        flags.add((star if handled.kind == "star" else handled.name).lower())
    names = {flag.name for flag in Flag if flag.value.flagname.decode().lower() in flags}
    if marks.handled or holds_handled(handled, flags, marks.labels):
        names.add(_HANDLED)
    return frozenset(names)


def _asks(node: object, present: frozenset[str], absent: frozenset[str]) -> bool:
    """Whether a criterion in ``node`` asks for one of ``present`` or the absence of one of
    ``absent``."""
    if not isinstance(node, dict):
        return False
    if "not" in node:
        return _asks(node["not"], absent, present)
    for combinator in ("and", "or"):
        if combinator in node:
            return any(_asks(item, present, absent) for item in node[combinator])
    kind = node.get("type")
    if kind in ("has_flag", "lacks_flag"):
        name, wanted = node.get("args", {}).get("flag"), kind == "has_flag"
    elif kind in _READS:
        name, wanted = _READS[kind]
    else:
        return False
    return name in (present if wanted else absent)
