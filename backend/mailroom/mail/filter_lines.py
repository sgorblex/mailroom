"""A line of the search syntax kept to narrow a list, criteria only: what a quick view
(``quick_views``) and a default filter (``default_filters``) filter by."""

from __future__ import annotations

from dataclasses import fields, replace
from typing import TYPE_CHECKING, Final, cast

from mailroom.errors import Refusal
from mailroom.mail.search_syntax import SearchSyntaxError, parse_search
from mailroom_core.mail import AllOf, SearchQuery, SearchTerm

if TYPE_CHECKING:
    from mailroom.mail.search_syntax import ParsedSearch
    from mailroom_core.mail import SearchCondition, TermField

_SCOPED: Final = "The filter takes no in: or account:; the list says where it reads."
_TEXT: Final = "The filter cannot ask for a message's text: lists read the mail index."
_EMPTY: Final = "Give the filter a criterion, or none at all."


def _parsed(line: str) -> ParsedSearch:
    try:
        return parse_search(line)
    except SearchSyntaxError as error:
        raise Refusal("invalid", "invalid_argument", error.message) from None


def condition(line: str) -> SearchCondition | None:
    """The line's criteria as one tree: its fields' terms and its groups, all ANDed; None when it
    asks nothing. ``line`` is one ``checked`` kept."""
    parsed = _parsed(line)
    terms: list[SearchCondition] = []
    for field in fields(parsed):
        value = getattr(parsed, field.name)
        if value is None or field.name in ("folder", "account", "where"):
            continue
        terms.append(SearchTerm(cast("TermField", field.name), value))
    if parsed.where is not None:
        terms.extend(parsed.where.terms if isinstance(parsed.where, AllOf) else (parsed.where,))
    if not terms:
        return None
    return terms[0] if len(terms) == 1 else AllOf(tuple(terms))


def checked(line: str) -> str:
    """``line`` trimmed, once it parses, names no scope, asks something and not a body's text
    (which the index cannot answer); else ``invalid_argument``."""
    parsed = _parsed(line)
    if parsed.folder is not None or parsed.account is not None:
        raise Refusal("invalid", "invalid_argument", _SCOPED)
    tree = condition(line)
    if tree is None:
        raise Refusal("invalid", "invalid_argument", _EMPTY)
    if SearchQuery(where=tree).reads_text():
        raise Refusal("invalid", "invalid_argument", _TEXT)
    return line.strip()


def applied(query: SearchQuery, line: str | None) -> SearchQuery:
    """``query`` ANDed with ``line`` (None: no filter), in its ``where``: a criterion both give
    never conflicts, it just matches nothing."""
    tree = None if line is None else condition(line)
    if tree is None:
        return query
    if query.where is None:
        return replace(query, where=tree)
    kept = query.where.terms if isinstance(query.where, AllOf) else (query.where,)
    return replace(query, where=AllOf((*kept, tree)))
