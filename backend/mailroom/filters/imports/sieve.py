"""Sieve scripts (RFC 5228) read into filters: the tests and actions a filter spec can say, the
rest reported. A pure translation: ``mailroom.filters.imports`` checks what it gives.

Each ``if`` (with its ``elsif`` and ``else`` branches, and the ``if`` blocks within) gives a filter
per branch holding actions; a branch's criterion is its test, and not the tests of the branches
before it; a ``stop`` keeps the filters after it off the mail its branch took. Roundcube's
``# rule:[Name]`` comment names the filter after it, and its ``if false #`` marks one disabled.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

import regex

from mailroom.filters.imports.common import (
    Imported,
    Problem,
    all_of,
    any_of,
    glob_pattern,
    literal_pattern,
    negated,
    one_action,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from mailroom.filters.service import Spec

MAX_DEPTH: Final = 20
"""Nested tests and blocks a script may hold."""
MAX_RULES: Final = 500
"""Filters and rules left out a script may give: far more than a rule set holds (100)."""


class SieveSyntaxError(ValueError):
    """The script is not one this reader can parse; the message says where."""


# --- Tokens -------------------------------------------------------------------------------------

_TOKEN = re.compile(
    r"""
    (?P<space>[ \t\r\n]+)
  | (?P<rule>\#[ \t]*rule:\[(?P<rule_name>[^\]\r\n]*)\][^\r\n]*)
  | (?P<comment>\#[^\r\n]*|/\*.*?\*/)
  | (?P<text>text:[ \t]*(?:\#[^\r\n]*)?\r?\n(?P<text_body>.*?)\r?\n\.\r?\n)
  | (?P<string>"(?:[^"\\]|\\.)*")
  | (?P<number>[0-9]+[KMGkmg]?)
  | (?P<tag>:[A-Za-z_][A-Za-z0-9_]*)
  | (?P<identifier>[A-Za-z_][A-Za-z0-9_]*)
  | (?P<punct>[\[\](),;{}])
    """,
    re.VERBOSE | re.DOTALL,
)


@dataclass(frozen=True, slots=True)
class _Token:
    kind: str
    value: str
    line: int


def _shown(value: str) -> str:
    """``value`` for an error message: a long one cut short."""
    return repr(value if len(value) <= 40 else value[:40] + "…")


def _unquoted(raw: str) -> str:
    return re.sub(r"\\(.)", r"\1", raw[1:-1], flags=re.DOTALL)


def _tokens(text: str) -> Iterator[_Token]:
    position, line = 0, 1
    while position < len(text):
        match = _TOKEN.match(text, position)
        if match is None:
            msg = f"line {line}: unexpected {_shown(text[position])}"
            raise SieveSyntaxError(msg)
        kind = match.lastgroup or ""
        raw = match.group(0)
        if kind == "rule_name":  # the outer group names it
            kind = "rule"
        if kind == "rule":
            yield _Token("rule", match.group("rule_name").strip(), line)
        elif kind == "text":
            body = match.group("text_body")
            # Dot-stuffing: a line starting ".." stands for one starting ".".
            yield _Token("string", re.sub(r"(?m)^\.\.", ".", body), line)
        elif kind == "string":
            yield _Token("string", _unquoted(raw), line)
        elif kind in ("number", "tag", "identifier", "punct"):
            yield _Token(kind, raw if kind != "identifier" else raw.lower(), line)
        line += raw.count("\n")
        position = match.end()


# --- Syntax tree -------------------------------------------------------------------------------


@dataclass(slots=True)
class Test:
    name: str
    tags: list[str] = field(default_factory=list)
    """Tagged arguments, lower case; ``:comparator`` with its value, ``:comparator=i;octet``."""
    args: list[list[str] | str] = field(default_factory=list)
    """Strings and string lists, in order; a number as its text."""
    tests: list[Test] = field(default_factory=list)
    line: int = 0


@dataclass(slots=True)
class Command:
    name: str
    tags: list[str] = field(default_factory=list)
    args: list[list[str] | str] = field(default_factory=list)
    test: Test | None = None
    block: list[Command] | None = None
    rule: str | None = None
    """The Roundcube rule name in the comment before it."""
    line: int = 0


class _Parser:
    def __init__(self, text: str) -> None:
        self.tokens = list(_tokens(text))
        self.at = 0
        self.depth = 0

    def peek(self) -> _Token | None:
        return self.tokens[self.at] if self.at < len(self.tokens) else None

    def take(self) -> _Token:
        token = self.peek()
        if token is None:
            msg = "the script ends too early"
            raise SieveSyntaxError(msg)
        self.at += 1
        return token

    def expect(self, value: str) -> None:
        token = self.take()
        if token.value != value or token.kind not in ("punct", "identifier"):
            msg = f"line {token.line}: expected {value!r}, found {_shown(token.value)}"
            raise SieveSyntaxError(msg)

    def at_punct(self, value: str) -> bool:
        token = self.peek()
        return token is not None and token.kind == "punct" and token.value == value

    def skip_comments(self) -> str | None:
        rule = None
        while (token := self.peek()) is not None and token.kind in ("space", "comment", "rule"):
            if token.kind == "rule":
                rule = token.value
            self.at += 1
        return rule

    def commands(self, *, until_brace: bool) -> list[Command]:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            msg = "the script nests blocks too deeply"
            raise SieveSyntaxError(msg)
        commands: list[Command] = []
        while True:
            rule = self.skip_comments()
            token = self.peek()
            if token is None:
                if until_brace:
                    msg = "a block is not closed"
                    raise SieveSyntaxError(msg)
                break
            if until_brace and self.at_punct("}"):
                self.at += 1
                break
            command = self.command()
            command.rule = rule
            commands.append(command)
        self.depth -= 1
        return commands

    def command(self) -> Command:
        token = self.take()
        if token.kind != "identifier":
            msg = f"line {token.line}: expected a command, found {_shown(token.value)}"
            raise SieveSyntaxError(msg)
        command = Command(token.value, line=token.line)
        if token.value in ("if", "elsif"):
            command.test = self.test()
            self.skip_comments()
            self.expect("{")
            command.block = self.commands(until_brace=True)
            return command
        if token.value == "else":
            self.skip_comments()
            self.expect("{")
            command.block = self.commands(until_brace=True)
            return command
        self.arguments(command)
        self.skip_comments()
        if self.at_punct("{"):
            self.at += 1
            command.block = self.commands(until_brace=True)
            return command
        self.expect(";")
        return command

    def arguments(self, into: Command | Test) -> None:
        while True:
            self.skip_comments()
            token = self.peek()
            if token is None:
                return
            if token.kind == "tag":
                self.at += 1
                tag = token.value.lower()
                if tag == ":comparator":
                    self.skip_comments()
                    tag = f":comparator={self.take().value.lower()}"
                into.tags.append(tag)
            elif token.kind in ("string", "number"):
                self.at += 1
                into.args.append(token.value)
            elif token.kind == "punct" and token.value == "[":
                self.at += 1
                into.args.append(self.string_list())
            else:
                return

    def string_list(self) -> list[str]:
        values: list[str] = []
        while True:
            self.skip_comments()
            token = self.take()
            if token.kind == "string":
                values.append(token.value)
            elif token.kind == "punct" and token.value == "]":
                return values
            elif token.kind != "punct" or token.value != ",":
                msg = f"line {token.line}: expected a string, found {_shown(token.value)}"
                raise SieveSyntaxError(msg)

    def test(self) -> Test:
        self.skip_comments()
        token = self.take()
        if token.kind != "identifier":
            msg = f"line {token.line}: expected a test, found {_shown(token.value)}"
            raise SieveSyntaxError(msg)
        self.depth += 1
        if self.depth > MAX_DEPTH:
            msg = "the script nests tests too deeply"
            raise SieveSyntaxError(msg)
        test = Test(token.value, line=token.line)
        if token.value in ("allof", "anyof"):
            self.skip_comments()
            self.expect("(")
            while True:
                test.tests.append(self.test())
                self.skip_comments()
                closing = self.take()
                if closing.value == ")":
                    break
                if closing.value != ",":
                    msg = f"line {closing.line}: expected ',' or ')', found {_shown(closing.value)}"
                    raise SieveSyntaxError(msg)
        elif token.value in ("not", _DISABLED):
            test.tests.append(self.test())
        else:
            self.arguments(test)
        self.depth -= 1
        return test


_DISABLED: Final = "__disabled__"
"""Stands for Roundcube's ``false #`` before the test of a rule turned off."""
_ROUNDCUBE_OFF: Final = re.compile(r"(?m)^([ \t]*(?:els)?if[ \t]+)false[ \t]*#[ \t]*(?=\S)")


def syntax_tree(text: str) -> list[Command]:
    """The script's commands; ``SieveSyntaxError`` when it cannot be read."""
    return _Parser(_ROUNDCUBE_OFF.sub(rf"\1{_DISABLED} ", text)).commands(until_brace=False)


# --- Translation -------------------------------------------------------------------------------

_MATCH_TYPES: Final = (":is", ":contains", ":matches", ":regex")
_ADDRESS_PARTS: Final = (":all", ":localpart", ":domain")
_CASE_BLIND: Final = (":comparator=i;ascii-casemap", ":comparator=i;unicode-casemap")
"""The comparators every translation keeps to: case-blind, as Sieve's default."""
_FLAGS: Final = {
    "\\seen": {"type": "mark_as_read"},
    "\\flagged": {"type": "star"},
    "\\answered": {"type": "mark_as_answered"},
}


def _strings(value: list[str] | str) -> list[str]:
    return value if isinstance(value, list) else [value]


def _match_type(test: Test) -> str:
    return next((tag for tag in test.tags if tag in _MATCH_TYPES), ":is")


def _checked_tags(test: Test, allowed: tuple[str, ...]) -> None:
    """``Problem`` for an option of ``test`` no translation keeps: a case-sensitive comparator,
    ``:user`` / ``:detail``, ``:mime``…"""
    for tag in test.tags:
        if tag.startswith(":comparator="):
            if tag not in _CASE_BLIND:
                raise Problem(f"the comparator {tag.removeprefix(':comparator=')}")
        elif tag not in allowed:
            raise Problem(f"the {tag} option")


def _regex(key: str) -> str:
    """A ``:regex`` key, ``Problem`` unless it compiles on its own: wrapped in a group, an
    unbalanced one would break out of it (``a)|(.*`` matching everything)."""
    try:
        regex.compile(key)
    except regex.error:
        raise Problem(f"the regular expression {_shown(key)}") from None
    return key


def _pattern(match: str, key: str) -> str:
    """A key of ``match`` (``:is``, ``:contains``, ``:matches``, ``:regex``) as a whole-string,
    case-blind pattern."""
    if match == ":matches":
        return glob_pattern(key)
    if match == ":regex":
        return f"(?i).*(?:{_regex(key)}).*"
    if match == ":contains":
        return f"(?i).*{literal_pattern(key)}.*"
    return f"(?i){literal_pattern(key)}"


# A header the filter engine reads, by match type: the criterion type and its argument.
_FROM: Final = {":is": ("from_is", "addr"), ":contains": ("from_contains", "addr")}
_TO: Final = {":is": ("to_is", "addr"), ":contains": ("to_contains", "addr")}
_CC: Final = {":is": ("cc_is", "addr"), ":contains": ("cc_contains", "addr")}
_BCC: Final = {":is": ("bcc_is", "addr"), ":contains": ("bcc_contains", "addr")}
_SUBJECT: Final = {":contains": ("subject_contains", "substring")}
_MATCHES: Final = {
    "from": "from_matches",
    "to": "to_matches",
    "cc": "cc_matches",
    "bcc": "bcc_matches",
    "subject": "subject_matches",
}
_PLAIN: Final = {"from": _FROM, "to": _TO, "cc": _CC, "bcc": _BCC, "subject": _SUBJECT}


_LIST_ID: Final = re.compile(r"<?[^\s<>@]+\.[^\s<>@]+>?")
"""A whole List-Id identifier (``dev.example.org``), not a fragment of one."""


def _leaf(type_: str, **args: object) -> Spec:
    return {"type": type_, "args": args}


def _header_criterion(header: str, test: Test, key: str) -> Spec:
    """One header and one key of an ``address``, ``header`` or ``envelope`` test."""
    name = header.strip().lower()
    match = _match_type(test)
    part = next((tag for tag in test.tags if tag in _ADDRESS_PARTS), ":all")
    if name == "list-id":
        # ``list_is`` compares the whole identifier: a ``:contains`` key only when it is one.
        if key.strip() and (match == ":is" or (match == ":contains" and _LIST_ID.fullmatch(key))):
            return _leaf("list_is", list_id=key)
        raise Problem(f"List-Id compared with {match} {_shown(key)}")
    if name not in _PLAIN:
        raise Problem(f"the {header} header")
    if part == ":domain":
        if name == "from" and match == ":is":
            return _leaf("from_domain", domain=key, incl_subdomains=False)
        pattern = _pattern(match, key).removeprefix("(?i)")
        return _leaf(_MATCHES[name], pattern=f"(?i).*@(?:{pattern})")
    if part == ":localpart":
        pattern = _pattern(match, key).removeprefix("(?i)")
        return _leaf(_MATCHES[name], pattern=f"(?i)(?:{pattern})@.*")
    plain = _PLAIN[name].get(match)
    leaf: Spec
    if plain is not None:
        type_, arg = plain
        leaf = _leaf(type_, **{arg: key})
    elif name == "subject" and match == ":is":
        leaf = _leaf("subject_matches", pattern=_pattern(":is", key))
    else:
        leaf = _leaf(_MATCHES[name], pattern=_pattern(match, key))
    if test.name == "header" and name == "from" and match != ":is":
        # The whole From header holds the sender's name too: "From contains Amazon".
        return any_of([leaf, _leaf("from_matches_name", pattern=_pattern(match, key))])
    return leaf


def criterion(test: Test) -> Spec:
    """``test`` as a filter criterion; ``Problem`` naming what it cannot say."""
    name = test.name
    if name == "true":
        return {"type": "anything"}
    if name == "false":
        return {"not": {"type": "anything"}}
    if name == "not":
        return negated(criterion(test.tests[0]))
    if name in ("allof", "anyof"):
        parts = [criterion(each) for each in test.tests]
        return all_of(parts) if name == "allof" else any_of(parts)
    if name in ("address", "header", "envelope"):
        if any(tag in (":count", ":value") for tag in test.tags):
            raise Problem("a relational comparison")
        _checked_tags(test, _MATCH_TYPES + (_ADDRESS_PARTS if name != "header" else ()))
        if len(test.args) != 2:
            raise Problem(f"a {name} test without headers and keys")
        headers, keys = _strings(test.args[0]), _strings(test.args[1])
        if name == "envelope":
            headers = [{"from": "from", "to": "to"}.get(h.lower(), h) for h in headers]
        return any_of([_header_criterion(h, test, k) for h in headers for k in keys])
    if name == "body":
        if len(test.args) != 1:
            raise Problem("a body test without keys")
        _checked_tags(test, (*_MATCH_TYPES, ":text"))
        match = _match_type(test)
        keys = _strings(test.args[0])
        if match == ":contains":
            return any_of([_leaf("body_contains", substring=key) for key in keys])
        # The body is searched anywhere: an unanchored regex, or a wildcard open at both ends.
        if match == ":regex":
            return any_of([_leaf("body_matches", pattern=f"(?i){_regex(key)}") for key in keys])
        if match == ":matches" and all(key.startswith("*") and key.endswith("*") for key in keys):
            return any_of([_leaf("body_matches", pattern=glob_pattern(key)) for key in keys])
        raise Problem(f"a body test with {match}")
    if name == "exists":
        raise Problem("an exists test")
    if name == "size":
        raise Problem("a size test")
    raise Problem(f"the {name} test")


@dataclass(slots=True)
class _Actions:
    specs: list[Spec] = field(default_factory=list)
    left_out: list[str] = field(default_factory=list)


def _actions(commands: list[Command], into: _Actions) -> None:
    for command in commands:
        name = command.name
        if name in ("require", "keep"):
            continue
        if name == "fileinto":
            if ":copy" in command.tags:
                into.left_out.append("fileinto :copy (a copy kept in the inbox)")
                continue
            folder = next((arg for arg in command.args if isinstance(arg, str)), None)
            if folder is None:
                into.left_out.append("fileinto without a folder")
                continue
            into.specs.append({"type": "move_to", "args": {"folder": [folder]}})
        elif name == "discard":
            into.specs.append({"type": "trash"})
        elif name in ("addflag", "setflag"):
            # The last argument holds the flags; one before it names a variable.
            listed = _strings(command.args[-1]) if command.args else []
            for flag in (word.lower() for each in listed for word in each.split()):
                action = _FLAGS.get(flag)
                if action is None:
                    into.left_out.append(f"the flag {flag}")
                else:
                    into.specs.append(dict(action))
        else:
            into.left_out.append(name)


_MOVES: Final = frozenset({"move_to", "trash"})
"""The actions ``_actions`` gives that take a message out of the folder."""


@dataclass(slots=True)
class _Walk:
    filters: list[Imported] = field(default_factory=list)
    count: int = 0
    stopped: list[Spec] = field(default_factory=list)
    """The criteria of the branches that ``stop``: no later filter acts on their mail."""
    ended: bool = False
    """A ``stop`` outside any test: nothing after it runs."""

    def add(self, imported: Imported) -> None:
        if len(self.filters) >= MAX_RULES:
            msg = f"the script holds more than {MAX_RULES} rules: import fewer at a time"
            raise SieveSyntaxError(msg)
        self.filters.append(imported)


def _branch_name(rule: str | None, walk: _Walk) -> str:
    walk.count += 1
    return rule or f"Sieve rule {walk.count}"


def _walk(
    commands: list[Command],
    walk: _Walk,
    within: list[Spec],
    rule: str | None,
    *,
    enabled: bool,
) -> None:
    """The filters of ``commands`` under the criteria ``within``, in order: the actions outside
    any ``if`` as one filter, up to the next ``if`` or ``stop``, and each ``if`` chain's
    branches."""
    loose = _Actions()
    loose_rule = rule
    index = 0
    while index < len(commands) and not walk.ended:
        command = commands[index]
        if command.name in ("elsif", "else"):
            msg = f"line {command.line}: {command.name} without an if before it"
            raise SieveSyntaxError(msg)
        if command.name == "stop":
            _emit(walk, within, loose, loose_rule, enabled=enabled)
            # A rule turned off stops nothing; mail moved away is out of later filters' reach.
            if not enabled or any(spec.get("type") in _MOVES for spec in loose.specs):
                return
            if within:
                walk.stopped.append(all_of(within))
            else:
                walk.ended = True
            return  # the rest of the block is never reached
        if command.name != "if":
            _actions([command], loose)
            loose_rule = loose_rule or command.rule
            index += 1
            continue
        _emit(walk, within, loose, loose_rule, enabled=enabled)
        loose, loose_rule = _Actions(), None
        chain = [command]
        index += 1
        while index < len(commands) and commands[index].name in ("elsif", "else"):
            chain.append(commands[index])
            index += 1
        _chain(chain, walk, within, enabled=enabled)
    _emit(walk, within, loose, loose_rule, enabled=enabled)


def _chain(chain: list[Command], walk: _Walk, within: list[Spec], *, enabled: bool) -> None:
    """An ``if`` and its ``elsif`` and ``else`` branches, each holding where the tests before it
    did not; a test no filter can say leaves out its branch and those after it."""
    before: list[Spec] = []
    first = chain[0].rule
    for position, branch in enumerate(chain):
        name = branch.rule or first
        if position and first is not None and branch.rule is None:
            name = f"{first}, otherwise" + (f" ({position})" if position > 1 else "")
        test = branch.test
        off = test is not None and test.name == _DISABLED
        if off and test is not None:
            test = test.tests[0]
        # A copy: ``before`` grows with this branch's test after.
        here: list[Spec] = [negated(any_of(list(before)))] if before else []
        if test is not None:
            try:
                tested = criterion(test)
            except Problem as problem:
                walk.add(Imported(_branch_name(name, walk), None, problem=str(problem)))
                for later in chain[position + 1 :]:
                    why = f"a branch after one that cannot be imported ({problem})"
                    walk.add(Imported(_branch_name(later.rule, walk), None, problem=why))
                return
            here.append(tested)
            before.append(tested)
        _walk(branch.block or [], walk, [*within, *here], name, enabled=enabled and not off)


def _emit(
    walk: _Walk, within: list[Spec], actions: _Actions, rule: str | None, *, enabled: bool
) -> None:
    """``actions`` under ``within`` as a filter, past the mail of the branches that stopped;
    nothing for no actions."""
    if not actions.specs and not actions.left_out:
        return
    name = _branch_name(rule, walk)
    if not actions.specs:
        walk.add(Imported(name, None, problem="only " + ", ".join(actions.left_out)))
        return
    parts = [*within, *([negated(any_of(list(walk.stopped)))] if walk.stopped else [])]
    criterion = all_of(parts) if parts else {"type": "anything"}
    spec = {"criterion": criterion, "action": one_action(actions.specs)}
    walk.add(Imported(name, spec, enabled=enabled, left_out=actions.left_out))


def sieve_filters(text: str, folder: Callable[[str], list[str]]) -> list[Imported]:
    """The script's filters, in order, each ``move_to`` folder given as ``folder`` splits its
    name; ``SieveSyntaxError`` when it cannot be read."""
    walk = _Walk()
    _walk(syntax_tree(text), walk, [], None, enabled=True)
    for imported in walk.filters:
        if imported.spec is not None:
            imported.spec = _with_folders(imported.spec, folder)
    return walk.filters


def _with_folders(spec: Spec, folder: Callable[[str], list[str]]) -> Spec:
    def action(node: Spec) -> Spec:
        if "seq" in node:
            return {"seq": [action(step) for step in node["seq"]]}
        if node.get("type") == "move_to":
            return {"type": "move_to", "args": {"folder": folder(node["args"]["folder"][0])}}
        return node

    return {**spec, "action": action(spec["action"])}
