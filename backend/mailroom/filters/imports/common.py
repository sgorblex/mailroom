"""What the readers of other mail clients' filters share: a filter as read, and the spec's
groups."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING

import regex

if TYPE_CHECKING:
    from mailroom.filters.service import Spec


class Problem(ValueError):  # noqa: N818 (a reason, not an error)
    """What a filter holds that a filter spec cannot say: the filter is left out."""


@dataclass(slots=True)
class Imported:
    """A filter as read: its spec, or why it is left out (``problem``)."""

    name: str
    spec: Spec | None
    enabled: bool = True
    problem: str | None = None
    """What it holds that no filter can say; None with no spec: it does nothing a filter does."""
    left_out: list[str] = field(default_factory=list)
    """Actions of it that no filter action does, left out of ``spec``."""


def all_of(parts: list[Spec]) -> Spec:
    return parts[0] if len(parts) == 1 else {"and": parts}


def any_of(parts: list[Spec]) -> Spec:
    return parts[0] if len(parts) == 1 else {"or": parts}


def negated(part: Spec) -> Spec:
    return part["not"] if set(part) == {"not"} else {"not": part}


def one_action(actions: list[Spec]) -> Spec:
    return actions[0] if len(actions) == 1 else {"seq": actions}


def literal_pattern(text: str) -> str:
    """``text`` as a regular expression matching it literally."""
    return regex.escape(text, special_only=True)


def glob_pattern(glob: str) -> str:
    """A Sieve or Thunderbird wildcard (``*`` any run, ``?`` one character, ``\\`` escaping the
    next) as a whole-string, case-blind regular expression."""
    out: list[str] = []
    escaped = False
    for char in glob:
        if escaped:
            out.append(literal_pattern(char))
            escaped = False
        elif char == "\\":
            escaped = True
        elif char == "*":
            out.append(".*")
        elif char == "?":
            out.append(".")
        else:
            out.append(literal_pattern(char))
    return "(?i)" + "".join(out)
