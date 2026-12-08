"""Thunderbird's message filters (``msgFilterRules.dat``) read into filters: the conditions and
actions a filter spec can say, the rest reported. A pure translation: ``mailroom.filters.imports``
checks what it gives.

The file is lines of ``key="value"``; each ``name`` starts a filter, holding ``enabled``,
``action`` lines each with its ``actionValue``, and one ``condition``: ``ALL``, or terms
``AND (attribute,operator,value)`` / ``OR (…)`` (Thunderbird joins them all one way). A folder is an
IMAP URI, ``imap://user@server/INBOX/Lists``: its path after the server, one segment per ``/``.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final
from urllib.parse import unquote, urlsplit

from mailroom.filters.imports.common import (
    Imported,
    Problem,
    all_of,
    any_of,
    literal_pattern,
    negated,
    one_action,
)

if TYPE_CHECKING:
    from mailroom.filters.service import Spec

_LINE: Final = re.compile(r'^\s*([A-Za-z]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$')


_NEW_MAIL: Final = 1
_PERIODIC: Final = 256
"""The bits of a filter's ``type`` for when it runs by itself: on new mail, periodically."""


class ThunderbirdSyntaxError(ValueError):
    """The file is not one this reader can parse; the message says where."""


@dataclass(slots=True)
class _Filter:
    name: str
    enabled: bool = True
    by_hand: bool = False
    """Thunderbird runs it only when asked (its ``type`` lacks new mail and periodic runs)."""
    actions: list[tuple[str, str]] = field(default_factory=list)
    condition: str = ""


def _value(raw: str) -> str:
    return re.sub(r"\\(.)", r"\1", raw)


def _filters(text: str) -> list[_Filter]:
    filters: list[_Filter] = []
    current: _Filter | None = None
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        match = _LINE.match(line)
        if match is None:
            msg = f'line {number}: expected key="value"'
            raise ThunderbirdSyntaxError(msg)
        key, value = match.group(1), _value(match.group(2))
        if key == "name":
            current = _Filter(value)
            filters.append(current)
        elif current is None:
            continue  # version, logging: before the first filter
        elif key == "enabled":
            current.enabled = value == "yes"
        elif key == "type" and value.strip().isdigit():
            current.by_hand = not int(value) & (_NEW_MAIL | _PERIODIC)
        elif key == "action":
            current.actions.append((value, ""))
        elif key == "actionValue" and current.actions:
            action, _ = current.actions[-1]
            current.actions[-1] = (action, value)
        elif key == "condition":
            current.condition = value
    return filters


# --- Conditions --------------------------------------------------------------------------------

_TERM: Final = re.compile(r'\s*(AND|OR)\s*\(((?:"(?:[^"\\]|\\.)*"|[^()"]|\((?:[^()]*)\))*)\)')


def _fields(term: str) -> tuple[str, str, str]:
    """``attribute,operator,value``: a quoted attribute (a custom header) or value may hold
    commas."""
    parts: list[str] = []
    rest = term
    for _ in range(2):
        rest = rest.lstrip()
        if rest.startswith('"'):
            end = re.match(r'"((?:[^"\\]|\\.)*)"', rest)
            if end is None:
                raise Problem(f"the condition {term}")
            parts.append(_value(end.group(1)))
            rest = rest[end.end() :]
        else:
            head, _, rest = rest.partition(",")
            parts.append(head.strip())
            rest = "," + rest
        rest = rest.lstrip()
        if not rest.startswith(","):
            raise Problem(f"the condition {term}")
        rest = rest[1:]
    value = rest.strip()
    if value.startswith('"') and value.endswith('"') and len(value) >= 2:
        value = _value(value[1:-1])
    return parts[0], parts[1], value


def _terms(condition: str) -> tuple[str, list[tuple[str, str, str]]]:
    condition = condition.strip()
    if condition in ("ALL", ""):
        return "AND", []
    terms: list[tuple[str, str, str]] = []
    joins: set[str] = set()
    position = 0
    while position < len(condition):
        match = _TERM.match(condition, position)
        if match is None:
            if condition[position:].strip():
                raise Problem(f"the condition {condition}")
            break
        joins.add(match.group(1))
        terms.append(_fields(match.group(2)))
        position = match.end()
    return ("OR" if joins == {"OR"} else "AND"), terms


_LIST_ID: Final = re.compile(r"<?[^\s<>@]+\.[^\s<>@]+>?")
"""A whole List-Id identifier (``dev.example.org``), not a fragment of one."""
_ADDRESS: Final = {"from": "from", "to": "to", "cc": "cc", "bcc": "bcc"}


def _leaf(type_: str, **args: object) -> Spec:
    return {"type": type_, "args": args}


def _text(attribute: str, operator: str, value: str) -> Spec:
    """``attribute`` (``from``, ``to``, ``subject``…) and ``operator`` on ``value``, before a
    negation."""
    if attribute == "age in days":
        return _age(operator, value)
    pattern = {
        "begins with": f"(?i){literal_pattern(value)}.*",
        "ends with": f"(?i).*{literal_pattern(value)}",
        "is": f"(?i){literal_pattern(value)}",
        "contains": f"(?i).*{literal_pattern(value)}.*",
    }.get(operator)
    if pattern is None:
        raise Problem(f"{attribute} {operator}")
    if attribute == "subject":
        if operator == "contains":
            return _leaf("subject_contains", substring=value)
        return _leaf("subject_matches", pattern=pattern)
    if attribute == "body":
        if operator == "contains":
            return _leaf("body_contains", substring=value)
        raise Problem(f"body {operator}")  # the body is searched anywhere: no "is" nor an end
    if attribute in ("to or cc", "all addresses"):
        bcc = attribute == "all addresses"
        to: Spec
        if operator in ("is", "contains"):
            to = _leaf(f"to_{operator}", addr=value, incl_cc=True, incl_bcc=bcc)
        else:
            to = _leaf("to_matches", pattern=pattern, incl_cc=True, incl_bcc=bcc)
        if attribute == "to or cc":
            return to
        sender = _text("from", operator, value)
        return any_of([sender, to])
    if attribute in ("list-id", '"list-id"'):
        # ``list_is`` compares the whole identifier: a "contains" value only when it is one.
        if operator == "is" or (operator == "contains" and _LIST_ID.fullmatch(value)):
            return _leaf("list_is", list_id=value)
        raise Problem(f"List-Id {operator} {value}")
    header = _ADDRESS.get(attribute)
    if header is None:
        raise Problem(f"the {attribute} condition")
    if header == "from" and operator != "is":
        # Thunderbird reads the whole From header, the sender's name too: "From contains Amazon".
        address = (
            _leaf("from_contains", addr=value)
            if operator == "contains"
            else _leaf("from_matches", pattern=pattern)
        )
        return any_of([address, _leaf("from_matches_name", pattern=pattern)])
    if operator in ("is", "contains"):
        return _leaf(f"{header}_{operator}", addr=value)
    if header == "to":
        return _leaf("to_matches", pattern=pattern, incl_cc=False, incl_bcc=False)
    return _leaf(f"{header}_matches", pattern=pattern)


def _age(operator: str, value: str) -> Spec:
    """Thunderbird's age in days, greater or less than whole days: sent before that many days
    ago, or not."""
    if not value.strip().isdigit() or operator not in ("is greater than", "is less than"):
        raise Problem(f"age in days {operator} {value}")
    older = _leaf("older_than_days", days=int(value))
    return older if operator == "is greater than" else negated(older)


_NEGATED: Final = {"doesn't contain": "contains", "isn't": "is"}


def _criterion(condition: str) -> Spec:
    join, terms = _terms(condition)
    if not terms:
        return {"type": "anything"}
    parts: list[Spec] = []
    for attribute, operator, value in terms:
        name, op = attribute.strip().lower(), operator.strip().lower()
        if op in _NEGATED:
            parts.append(negated(_text(name, _NEGATED[op], value)))
        else:
            parts.append(_text(name, op, value))
    return any_of(parts) if join == "OR" else all_of(parts)


# --- Actions -----------------------------------------------------------------------------------


def _folder(uri: str) -> list[str]:
    parts = urlsplit(uri)
    if parts.scheme not in ("imap", "imaps", "owl", "ews"):
        raise Problem(f"a move to a local folder ({uri})")
    segments = [unquote(segment) for segment in parts.path.split("/") if segment]
    if not segments:
        raise Problem(f"a move to {uri}")
    return segments


_PLAIN: Final = {
    "mark read": {"type": "mark_as_read"},
    "mark unread": {"type": "mark_as_unread"},
    "mark flagged": {"type": "star"},
    "delete": {"type": "trash"},
}
_IGNORED: Final = frozenset({"stop execution"})


def _actions(pairs: list[tuple[str, str]]) -> tuple[list[Spec], list[str]]:
    specs: list[Spec] = []
    left_out: list[str] = []
    for action, value in pairs:
        name = action.strip().lower()
        if name in _IGNORED:
            continue
        if name == "move to folder":
            try:
                specs.append({"type": "move_to", "args": {"folder": _folder(value)}})
            except Problem as problem:
                left_out.append(str(problem))
        elif name == "junkscore" and value.strip() == "100":
            specs.append({"type": "junk"})
        elif name in _PLAIN:
            specs.append(dict(_PLAIN[name]))
        else:
            left_out.append(action if not value else f"{action} ({value})")
    return specs, left_out


def thunderbird_filters(text: str) -> list[Imported]:
    """The file's filters, in order; ``ThunderbirdSyntaxError`` when it cannot be read."""
    out: list[Imported] = []
    for each in _filters(text):
        try:
            criterion = _criterion(each.condition)
        except Problem as problem:
            out.append(Imported(each.name, None, enabled=each.enabled, problem=str(problem)))
            continue
        specs, left_out = _actions(each.actions)
        if not specs:
            why = "only " + ", ".join(left_out) if left_out else None
            out.append(Imported(each.name, None, enabled=each.enabled, problem=why))
            continue
        spec = {"criterion": criterion, "action": one_action(specs)}
        # One Thunderbird runs only by hand would run by itself here: it comes in disabled.
        enabled = each.enabled and not each.by_hand
        out.append(Imported(each.name, spec, enabled=enabled, left_out=left_out))
    return out
