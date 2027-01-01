"""Replacing one piece of a body, given as a model read it (`render_body`, `html_window`)."""

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

from mailroom_core.render.body import html_visible
from mailroom_core.render.sanitize import INVISIBLE

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

_NAME_START: Final = re.compile(r"&#(85|117);(?=ntrusted)")
"""How `html_shown` writes the first letter of the envelope's tag name."""
_REFERENCE: Final = re.compile(r"&(?:#\d{1,8}|[A-Za-z][A-Za-z0-9]{0,31});")
_LONGEST_REFERENCE: Final = 34
_HIDDEN: Final = INVISIBLE.pattern[1:-1]
_TEXT_RUN: Final = re.compile(
    f"(?P<line>[\n\u2028\u2029])|(?P<hidden>[{_HIDDEN}]+)|[^\n\u2028\u2029{_HIDDEN}]+"
)
_FORGED_NAME: Final = re.compile(r"(untrusted)([\s_-]*e?)(mail)", re.IGNORECASE)


class PieceNotOnceError(ValueError):
    """The piece is in none (`several` False) or in more than one place of the body."""

    def __init__(self, *, several: bool) -> None:
        """Sets which of the two it is."""
        super().__init__("in several places" if several else "not there")
        self.several = several


def with_html_replaced(html: str, old: str, new: str) -> str:
    """`html`, sanitised, with `new` for its one piece `old`, in the form `html_shown` gives but
    for the tag name (an equal document). A piece that starts or ends inside a character
    reference is none: the document has no such text."""
    whole = html_visible(_lines(html))
    piece = html_visible(_NAME_START.sub(lambda m: chr(int(m.group(1))), _lines(old)))
    piece = piece.replace("\u00a0", "&nbsp;")

    def places() -> Iterator[tuple[int, int]]:
        start = whole.find(piece)
        while start >= 0:
            end = start + len(piece)
            if not _in_reference(whole, start) and not _in_reference(whole, end):
                yield start, end
            start = whole.find(piece, start + 1)

    return _replaced(whole, piece, places, html_visible(_lines(new)))


def with_text_replaced(text: str, old: str, new: str) -> str:
    """`text`, plain, with `new` for its one piece `old`. A read drops what a reader cannot see,
    the spaces that end a line and the blank lines past the first, and rewrites the envelope's
    tag name: `old` matches with or without them."""
    whole, piece = _lines(text), _shown(_lines(old)).text
    shown = _shown(whole)

    def places() -> Iterator[tuple[int, int]]:
        at = shown.text.find(piece)
        while at >= 0:
            yield shown.starts[at], shown.ends[at + len(piece) - 1]
            at = shown.text.find(piece, at + 1)

    return _replaced(whole, piece, places, _lines(new))


@dataclass(slots=True)
class _Shown:
    """A text as a read shows it, and where in the text each of its characters comes from."""

    text: str = ""
    starts: list[int] = field(default_factory=list)
    ends: list[int] = field(default_factory=list)


def _shown(text: str) -> _Shown:
    """`text` as a read shows it, in one pass, whatever it holds: what is left out belongs to the
    character before it, and the spaces that end a line to its line break."""
    chars: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    for run in _TEXT_RUN.finditer(text):
        if run["hidden"] is not None:
            if ends:
                ends[-1] = run.end()
        elif run["line"] is None:
            chars.extend(run.group())
            starts.extend(range(run.start(), run.end()))
            ends.extend(range(run.start() + 1, run.end() + 1))
        else:
            while chars and chars[-1] != "\n" and chars[-1].isspace():
                del chars[-1], starts[-1], ends[-1]
            if chars[-2:] == ["\n", "\n"]:
                ends[-1] = run.end()
            else:
                starts.append(ends[-1] if ends else 0)
                chars.append("\n")
                ends.append(run.end())
    return _with_neutral_names("".join(chars), starts, ends)


def _with_neutral_names(text: str, starts: list[int], ends: list[int]) -> _Shown:
    """The envelope's tag name as `untrusted` writes it: its dash stands for what is between its
    words."""
    shown = _Shown()
    parts: list[str] = []
    done = 0
    for name in _FORGED_NAME.finditer(text):
        before, after = name.span(2)
        parts += [text[done : name.start()], "untrusted-mail"]
        shown.starts += [*starts[done:before], ends[before - 1]]
        shown.ends += [*ends[done:before], starts[after]]
        shown.starts += starts[after : name.end()]
        shown.ends += ends[after : name.end()]
        done = name.end()
    shown.text = "".join([*parts, text[done:]])
    shown.starts += starts[done:]
    shown.ends += ends[done:]
    return shown


def _replaced(
    whole: str, piece: str, places: Callable[[], Iterator[tuple[int, int]]], new: str
) -> str:
    if piece == "":
        raise PieceNotOnceError(several=False)
    found = places()
    first = next(found, None)
    if first is None:
        raise PieceNotOnceError(several=False)
    if next(found, None) is not None:
        raise PieceNotOnceError(several=True)
    start, end = first
    return f"{whole[:start]}{new}{whole[end:]}"


def _in_reference(html: str, position: int) -> bool:
    start = html.rfind("&", max(0, position - _LONGEST_REFERENCE), position)
    match = _REFERENCE.match(html, start) if start >= 0 else None
    return match is not None and match.end() > position


def _lines(text: str) -> str:
    return re.sub(r"\r\n?", "\n", text)
