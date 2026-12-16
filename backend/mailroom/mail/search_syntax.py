"""The search syntax: one line such as ``from:ada is:unread "board meeting"`` as a search's
criteria, its folder and its account, the keys of ``docs/requirements/mail-client.md`` (*Search
syntax*), with Gmail's operators: terms side by side all match, ``OR`` between them either does,
``-`` before a term or a group negates it, parentheses group; as in Gmail, ``-`` binds tightest,
then ``OR``, then terms side by side (``a b OR c`` is ``a`` and ``b OR c``). The terms ANDed at
the top are a ``ParsedSearch``'s fields, as before the operators; its groups are
``where``, mailroom-core's tree of criteria, and so are ``tag:`` terms, which a line may give
several of. Pure: it names an account as written (an id, ``*``
or a name), and ``named_accounts`` resolves that among the accounts the caller gives. The web
client parses the same grammar in TypeScript; both are held to
``web/src/test/search-syntax-vectors.json``."""

from __future__ import annotations

import re
from dataclasses import dataclass, fields, replace
from datetime import date
from typing import TYPE_CHECKING, Any, Final, Literal, cast

from mailroom.errors import Refusal
from mailroom_core.mail import AllOf, AnyOf, Negated, SearchQuery, SearchTerm

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from mailroom_core.config import AccountConfig
    from mailroom_core.mail import SearchCondition, TermField

type Every = Literal["*"]
EVERY: Final[Every] = "*"


def named_accounts(written: str, accounts: Sequence[AccountConfig]) -> list[int] | Every:
    """The accounts a search query's ``account:`` names among ``accounts``: ``*``, every one; an
    id, by its digits (whether it is among them is the caller's to check); else those whose
    name, else login, it is, ignoring case. It names an account when this is exactly one."""
    if written == EVERY:
        return EVERY
    if written.isascii() and written.isdigit():
        return [int(written)]
    wanted = written.casefold()
    found = [a.id for a in accounts if (a.name or "").casefold() == wanted]
    return found or [a.id for a in accounts if a.login.casefold() == wanted]


SyntaxCode = Literal[
    "unterminated_quote",
    "empty_value",
    "bad_value",
    "bad_date",
    "conflict",
    "unbalanced_parens",
    "dangling_or",
    "empty_group",
    "scope_in_group",
    "too_complex",
]

MAX_DEPTH: Final = 8
"""Groups and negations inside one another, at most."""
MAX_NODES: Final = 50
"""Terms and operators of a line's groups, at most."""

_SPACE: Final = frozenset(" \t\n\r\f\v")
_KEY: Final = re.compile(r"([A-Za-z_]+):")
_DATE: Final = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_FIELD: Final = {
    "from": "sender",
    "to": "to",
    "subject": "subject",
    "in": "folder",
    "account": "account",
    "tag": "tag",
}
_GROUPED: Final = frozenset({"tag"})
"""Fields a line may give more than once: their terms ANDed at the top go to ``where``."""
_SCOPE: Final = frozenset({"folder", "account"})
_DATES: Final = {"after": "since", "before": "before"}
_IS: Final = {
    "unread": ("unread", True),
    "read": ("unread", False),
    "flagged": ("flagged", True),
    "handled": ("handled", True),
    "to_sort": ("handled", True),
}
_HAS: Final = {"attachment": ("has_attachment", True)}
_FLAGS: Final = {"is": _IS, "has": _HAS}
_FORMER: Final = frozenset({"to_sort"})
"""Values still read under their former name, which nothing offers."""
_TWICE: Final = "Two terms ask for different values of the same criterion."
_OR: Final = "OR"
_MESSAGES: Final[dict[SyntaxCode, str]] = {
    "unbalanced_parens": "A parenthesis is not closed.",
    "dangling_or": "OR needs a term on each side.",
    "empty_group": "A group or a negation holds no term.",
    "scope_in_group": "in: and account: cannot go in a group, on either side of OR or after -.",
    "too_complex": (
        f"The search has more than {MAX_NODES} terms and operators in groups, or groups more "
        f"than {MAX_DEPTH} deep."
    ),
}


class SearchSyntaxError(ValueError):
    """``code`` names the fault; ``message`` says it without quoting the query."""

    def __init__(self, code: SyntaxCode, message: str | None = None) -> None:
        text = _MESSAGES.get(code, "") if message is None else message
        super().__init__(text)
        self.code: SyntaxCode = code
        self.message = text

    def refusal(self, *, coded_text: bool = False) -> Refusal:
        """As a front end refuses the line: ``invalid_argument``, its message (followed by its
        code in parentheses with ``coded_text``, for an agent, which reads only the text), the
        code as the answer's ``syntax``."""
        text = f"{self.message} ({self.code})" if coded_text else self.message
        return Refusal("invalid", "invalid_argument", text, extra={"syntax": self.code})


@dataclass(frozen=True, slots=True)
class ParsedSearch:
    """What a query asks for; ``None`` is not asked. ``where``: its groups, which must match
    too."""

    sender: str | None = None
    to: str | None = None
    subject: str | None = None
    text: str | None = None
    since: date | None = None
    before: date | None = None
    unread: bool | None = None
    flagged: bool | None = None
    has_attachment: bool | None = None
    handled: bool | None = None
    folder: str | None = None
    account: str | None = None
    where: SearchCondition | None = None

    def query(self, gmail_query: str | None = None) -> SearchQuery:
        """Its criteria, groups included, as mailroom-core's query, with ``gmail_query``; the
        scope (``folder``, ``account``) is the caller's to apply."""
        return SearchQuery(
            sender=self.sender,
            to=self.to,
            subject=self.subject,
            text=self.text,
            since=self.since,
            before=self.before,
            unread=self.unread,
            flagged=self.flagged,
            handled=self.handled,
            has_attachment=self.has_attachment,
            gmail_query=gmail_query,
            where=self.where,
        )

    def as_json(self) -> dict[str, object]:
        """The fields given, named as ``POST /search`` names them (``from``, ``since``...), dates
        as ``YYYY-MM-DD``, ``where`` as ``condition_json`` writes it: the shared test vectors'
        form."""
        out: dict[str, object] = {}
        for field in fields(self):
            value = getattr(self, field.name)
            if value is None:
                continue
            if field.name == "where":
                out["where"] = condition_json(value)
            else:
                out[_json_name(field.name)] = _json_value(value)
        return out


def _json_name(name: str) -> str:
    return "from" if name == "sender" else name


def _json_value(value: object) -> object:
    return value.isoformat() if isinstance(value, date) else value


def condition_json(condition: SearchCondition) -> object:
    """``condition`` as JSON: a term ``{"from": "ada"}`` (a field as ``POST /search`` names it),
    ``{"and": [...]}``, ``{"or": [...]}``, ``{"not": ...}``; also its canonical form."""
    if isinstance(condition, SearchTerm):
        return {_json_name(condition.field): _json_value(condition.value)}
    if isinstance(condition, Negated):
        return {"not": condition_json(condition.term)}
    name = "and" if isinstance(condition, AllOf) else "or"
    return {name: [condition_json(term) for term in condition.terms]}


@dataclass(frozen=True, slots=True)
class _Word:
    """A term of the line, as written: its key (lowercased) when the syntax knows it."""

    key: str | None
    value: str


type _Token = _Word | Literal["(", ")", "OR", "-"]
type _Node = (
    _Word | tuple[Literal["and", "or"], list[_Node]] | tuple[Literal["not", "group"], _Node]
)


def _value(query: str, start: int) -> tuple[str, int, int]:
    """The value from ``start`` up to the next space outside quotes, its quotes dropped, where it
    ends, and how many closing parentheses end it outside quotes."""
    out: list[str] = []
    closing = 0
    i = start
    while i < len(query) and query[i] not in _SPACE:
        if query[i] == '"':
            end = query.find('"', i + 1)
            if end < 0:
                message = "A quote is not closed."
                raise SearchSyntaxError("unterminated_quote", message)
            out.append(query[i + 1 : end])
            closing = 0
            i = end + 1
        else:
            out.append(query[i])
            closing = closing + 1 if query[i] == ")" else 0
            i += 1
    return "".join(out), i, closing


def _known(key: str) -> bool:
    return key in _FIELD or key in _DATES or key in _FLAGS


def _tokens(query: str) -> tuple[list[_Token], bool]:
    """The line's tokens, and whether a quote is left open after them (none follows one). ``(``
    opens a group where a term starts; ``)`` ends one, where a term ends, while one is open
    (else it is the term's); ``-`` before a term or a group negates it; ``OR`` alone, never
    after ``-``, is the operator."""
    out: list[_Token] = []
    depth = 0
    i = 0
    while i < len(query):
        char = query[i]
        if char in _SPACE:
            i += 1
            continue
        if char == "(":
            out.append("(")
            depth += 1
            i += 1
            continue
        if char == ")" and depth > 0:
            out.append(")")
            depth -= 1
            i += 1
            continue
        if char == "-" and i + 1 < len(query) and query[i + 1] not in _SPACE | {")"}:
            out.append("-")
            i += 1
            continue
        match = _KEY.match(query, i)
        key = match.group(1).lower() if match else ""
        known = match is not None and _known(key)
        try:
            value, end, closing = _value(query, match.end() if known and match else i)
        except SearchSyntaxError:
            return out, True
        closed = min(closing, depth)
        if closed:
            value = value[:-closed]
        bare = query[i:end]
        if not known and bare[: len(bare) - closed] == _OR and (not out or out[-1] != "-"):
            out.append("OR")
        else:
            out.append(_Word(key if known else None, value))
        out.extend([")"] * closed)
        depth -= closed
        i = end
    return out, False


class _Parser:
    """The tokens as a tree, as Gmail reads them: AND of ORs of negated terms and groups (``-``
    binds tighter than ``OR``, ``OR`` tighter than terms side by side)."""

    def __init__(self, tokens: list[_Token]) -> None:
        self.tokens = tokens
        self.at = 0

    def _peek(self) -> _Token | None:
        return self.tokens[self.at] if self.at < len(self.tokens) else None

    def line(self) -> _Node:
        node = self._all(0)
        if self._peek() is not None:  # a `)` the tokens close no group with: never made
            raise SearchSyntaxError("unbalanced_parens")
        return node

    def _all(self, depth: int) -> _Node:
        items: list[_Node] = []
        while self._peek() not in (None, ")"):
            items.append(self._any(depth))
        return items[0] if len(items) == 1 else ("and", items)

    def _any(self, depth: int) -> _Node:
        if self._peek() == "OR":
            raise SearchSyntaxError("dangling_or")
        branches = [self._one(depth)]
        while self._peek() == "OR":
            self.at += 1
            if self._peek() in (None, ")", "OR"):
                raise SearchSyntaxError("dangling_or")
            branches.append(self._one(depth))
        return branches[0] if len(branches) == 1 else ("or", branches)

    def _one(self, depth: int) -> _Node:
        token = self._peek()
        self.at += 1
        if depth >= MAX_DEPTH and token in ("-", "("):
            raise SearchSyntaxError("too_complex")
        if token == "-":
            if self._peek() in (None, ")", "OR"):
                raise SearchSyntaxError("empty_group")
            return ("not", self._one(depth + 1))
        if token == "(":
            inner = self._all(depth + 1)
            if self._peek() != ")":
                raise SearchSyntaxError("unbalanced_parens")
            self.at += 1
            if inner == ("and", []):
                raise SearchSyntaxError("empty_group")
            return ("group", inner)
        assert isinstance(token, _Word)
        return token


def _date(key: str, value: str) -> date:
    if _DATE.fullmatch(value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    message = f"{key}: takes a date as YYYY-MM-DD."
    raise SearchSyntaxError("bad_date", message)


def _meaning(word: _Word) -> tuple[str, object]:
    """The criterion a term sets and its value: ``text`` for a word; refused when it sets
    none."""
    key, value = word.key, word.value
    if key is None:
        return "text", value
    if not value:
        message = f"{key}: needs a value."
        raise SearchSyntaxError("empty_value", message)
    if key in _FIELD:
        return _FIELD[key], value
    if key in _DATES:
        return _DATES[key], _date(key, value)
    flag = _FLAGS[key].get(value.lower())
    if flag is None:
        options = ", ".join(name for name in _FLAGS[key] if name not in _FORMER)
        message = f"{key}: takes {options}."
        raise SearchSyntaxError("bad_value", message)
    return flag


def _top(node: _Node) -> list[_Node]:
    """The items ANDed at the top of the line."""
    return node[1] if isinstance(node, tuple) and node[0] == "and" else [node]


def _set(parsed: ParsedSearch, name: str, value: object, conflict: str = _TWICE) -> ParsedSearch:
    """``parsed`` with ``name`` set to ``value``; refused with ``conflict`` when it already holds
    something else."""
    before = getattr(parsed, name)
    if before is not None and before != value:
        raise SearchSyntaxError("conflict", conflict)
    changes: dict[str, Any] = {name: value}
    return replace(parsed, **changes)


def _condition(node: _Node) -> SearchCondition | None:
    """A group as mailroom-core's tree: an AND's words joined by one space into one text term,
    as at the top; None for one that asks nothing (only empty words)."""
    if isinstance(node, _Word):
        field, value = _meaning(node)
        if field in _SCOPE:
            raise SearchSyntaxError("scope_in_group")
        if field == "text" and not value:
            return None
        return SearchTerm(cast("TermField", field), cast("str | date | bool", value))
    if node[0] == "group":
        return _condition(node[1])
    if node[0] == "not":
        inner = _condition(node[1])
        if inner is None:
            raise SearchSyntaxError("empty_group")
        return inner.term if isinstance(inner, Negated) else Negated(inner)
    kind, children = node
    terms: list[SearchCondition] = []
    words: list[str] = []
    for child in children:
        inner = _condition(child)
        if isinstance(inner, SearchTerm) and inner.field == "text" and kind == "and":
            if not words:
                terms.append(inner)  # where the words go
            words.append(str(inner.value))
        elif inner is None and kind == "or":
            raise SearchSyntaxError("empty_group")
        elif inner is not None:
            same = AllOf if kind == "and" else AnyOf
            terms.extend(inner.terms if isinstance(inner, same) else [inner])
    if len(words) > 1:
        at = next(i for i, t in enumerate(terms) if isinstance(t, SearchTerm) and t.field == "text")
        terms[at] = SearchTerm("text", " ".join(words))
    if not terms:
        return None
    if len(terms) == 1:
        return terms[0]
    return AllOf(tuple(terms)) if kind == "and" else AnyOf(tuple(terms))


def _size(condition: SearchCondition) -> tuple[int, int]:
    """Its nodes, and how deep its operators go."""
    if isinstance(condition, SearchTerm):
        return 1, 0
    inner = [condition.term] if isinstance(condition, Negated) else list(condition.terms)
    sizes = [_size(term) for term in inner]
    return 1 + sum(n for n, _ in sizes), 1 + max(d for _, d in sizes)


def parse_search(query: str) -> ParsedSearch:
    """``query`` as criteria. Terms are separated by spaces; ``key:value`` with a key of the
    syntax sets that criterion, any other term (an unknown key's too) is text, the words ANDed
    side by side joined by one space. Keys and the values of ``is:`` and ``has:`` ignore case.
    Double quotes keep spaces in a value and drop out of it (and make ``OR``, ``-`` and
    parentheses plain text). ``OR`` (in capitals) between terms, ``-`` before one or a group,
    parentheses around several, ``-`` binding tighter than ``OR`` and ``OR`` tighter than terms
    side by side, as in Gmail: the terms ANDed at the top of the line are the fields, the rest
    (``b OR c`` in ``a b OR c``) ``where``. Refused (``SearchSyntaxError``), at the first term
    at fault, then: a key given twice at the top with different values (``is:read is:unread``
    too), a quote not closed, a parenthesis not closed, ``OR`` without a term on a side, an
    empty group or negation, more than ``MAX_NODES`` nodes or ``MAX_DEPTH`` levels in the
    groups, ``in:`` or ``account:`` in a group or as an operand of ``OR``."""
    tokens, unterminated = _tokens(query)
    try:
        tree: _Node | None = _Parser(tokens).line()
        fault: SearchSyntaxError | None = None
    except SearchSyntaxError as error:
        tree, fault = None, error
    meanings = {id(word): _meaning(word) for word in tokens if isinstance(word, _Word)}
    parsed = ParsedSearch()
    text: list[str] = []
    groups: list[_Node] = []
    for item in [] if tree is None else _top(tree):
        if not isinstance(item, _Word):
            groups.append(item)
            continue
        field, value = meanings[id(item)]
        if field in _GROUPED:
            groups.append(item)
        elif field == "text":
            if value:
                text.append(str(value))
        else:
            parsed = _set(parsed, field, value)
    if unterminated:
        raise SearchSyntaxError("unterminated_quote", "A quote is not closed.")
    if fault is not None:
        raise fault
    where = _condition(("and", groups))
    if where is not None:
        nodes, depth = _size(where)
        if nodes > MAX_NODES or depth > MAX_DEPTH:
            raise SearchSyntaxError("too_complex")
        parsed = replace(parsed, where=where)
    return replace(parsed, text=" ".join(text)) if text else parsed


def _written(value: str) -> str:
    """``value`` as a term writes it: quoted when it holds a space, a colon or a parenthesis, or
    is empty."""
    plain = value and not any(c in _SPACE or c in ":()" for c in value)
    return value if plain else f'"{value}"'


def with_folder(query: str, change: Callable[[str], str | None]) -> str:
    """``query`` with each ``in:`` term's folder passed to ``change``: the term written again
    with the folder it gives, or dropped, with the spaces after it, for None; the rest of the line
    as it was. A folder the syntax cannot write (a double quote) keeps its term. ``query`` is one
    ``parse_search`` takes."""
    out: list[str] = []
    at = i = 0
    while i < len(query):
        if query[i] in _SPACE:
            i += 1
            continue
        start = i
        match = _KEY.match(query, i)
        value, i, _ = _value(query, match.end() if match else i)
        if match is None or match.group(1).lower() != "in" or not value:
            continue
        folder = change(value)
        if folder == value or (folder is not None and '"' in folder):
            continue
        out.append(query[at:start])
        if folder is None:
            while i < len(query) and query[i] in _SPACE:
                i += 1
        else:
            out.append(f"in:{_written(folder)}")
        at = i
    return ("".join(out) + query[at:]).strip()


def combined(first: ParsedSearch, second: ParsedSearch, conflict: str) -> ParsedSearch:
    """What both ask for, their groups ANDed; refused with ``conflict`` when they give one
    criterion different values."""
    out = first
    for field in fields(second):
        value = getattr(second, field.name)
        if value is not None and field.name != "where":
            out = _set(out, field.name, value, conflict)
    groups = [g for g in (first.where, second.where) if g is not None]
    if len(groups) == 2:
        terms = [t for g in groups for t in (g.terms if isinstance(g, AllOf) else (g,))]
        return replace(out, where=AllOf(tuple(terms)))
    return replace(out, where=groups[0]) if groups else out
