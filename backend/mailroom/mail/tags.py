"""The user's tags (``docs/requirements/tags.md``): listing, making, renaming, colouring, ordering
and deleting them, what mailroom-core is told of them (``core_tags``), and which of them a
message holds, as the index or the server read it."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Final, Literal, get_args

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from mailroom.accounts.handled import handled_marks
from mailroom.errors import Refusal
from mailroom.models import Filter, RuleSet, Tag, User
from mailroom_core import mail as core
from mailroom_core.mail import MailError, search_terms
from mailroom_core.render import clean_header

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from sqlalchemy.engine import Connection
    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom_core.mail import SearchQuery

logger = logging.getLogger(__name__)

Colour = Literal["gray", "blue", "violet", "green", "terracotta", "rose", "amber", "teal"]
COLOURS: Final[tuple[Colour, ...]] = get_args(Colour)
MAX_USER_TAGS: Final = 50
"""Tags a user may have (mailroom-core's ``MAX_TAGS`` is those of one change)."""
MAX_IN_USE_LISTED: Final = 10
"""The rule sets a delete's ``tag_in_use`` refusal names."""
TAG_FILTER_TYPES: Final = ("has_tag", "lacks_tag", "add_tag", "remove_tag")
"""The criteria and actions of the filter engine that name a tag, by its keyword (``args.tag``)."""

_TAG_ARGS: Final = "$.** ? ({}).args.tag".format(
    " || ".join(f'@.type == "{type_}"' for type_ in TAG_FILTER_TYPES)
)
"""The tags a filter's spec names, by keyword: the ``args.tag`` of its tag criteria and
actions."""


_NAME_INDEX: Final = "uq_tag_user_id_name"
_KEYWORD_INDEX: Final = "uq_tag_user_id_keyword"


def _log(event: str, user_id: int, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, **extra})


def tags_of(db: Session, user_id: int) -> list[Tag]:
    """The user's tags, in their order."""
    query = select(Tag).where(Tag.user_id == user_id).order_by(Tag.position, Tag.id)
    return list(db.scalars(query))


def read_tags(ctx: AppContext, user_id: int) -> list[Tag] | None:
    """``tags_of`` in a session of its own, for a call that holds none; None when the database
    cannot be read (logged), so that a mail answer is not lost to it."""
    try:
        with ctx.session_maker() as db:
            return tags_of(db, user_id)
    except SQLAlchemyError as exc:
        logger.warning(
            "tags_unreadable",
            extra={"event": "tags_unreadable", "user_id": user_id, "error": type(exc).__name__},
        )
        return None


def core_tags(db: Session | Connection, user_id: int) -> list[core.Tag]:
    """The user's tags as mailroom-core keeps them, in their order. By column: a ``Connection``,
    which the mail connections look them up on, gives rows and never a ``Tag``."""
    query = (
        select(Tag.keyword, Tag.label, Tag.name)
        .where(Tag.user_id == user_id)
        .order_by(Tag.position, Tag.id)
    )
    return [core.Tag(keyword, label, name) for keyword, label, name in db.execute(query)]


def owned(db: Session, user_id: int, tag_id: int) -> Tag:
    """The user's tag, or ``tag_not_found``."""
    row = db.scalar(select(Tag).where(Tag.id == tag_id, Tag.user_id == user_id))
    if row is None:
        raise Refusal("not_found", "tag_not_found", "No such tag.", coded=True)
    return row


def keywords_of(db: Session, user_id: int, tag_ids: Iterable[int]) -> list[str]:
    """The keyword of each of ``tag_ids``, in their order; ``tag_not_found`` for one that is
    not the user's."""
    wanted = list(tag_ids)
    found = {
        tag.id: tag.keyword
        for tag in db.scalars(select(Tag).where(Tag.user_id == user_id, Tag.id.in_(wanted)))
    }
    if len(found) < len(set(wanted)):
        raise Refusal("not_found", "tag_not_found", "No such tag.", coded=True)
    return [found[tag_id] for tag_id in wanted]


def _lock(db: Session, user_id: int) -> None:
    """One change of the user's tags at a time: their names, keywords and order span rows."""
    db.execute(select(User.id).where(User.id == user_id).with_for_update())


def _name(name: str) -> str:
    try:
        return core.check_tag_name(name)
    except MailError as error:
        raise Refusal("invalid", "invalid_argument", error.message) from None


def _flush(db: Session) -> None:
    """Writes the row, ``tag_exists`` when another of the user's has its name."""
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        if _NAME_INDEX not in str(error.orig):
            raise
        raise Refusal("conflict", "tag_exists", "Another of your tags has that name.") from None


def _taken(db: Session, user_id: int, kind: Literal["keyword", "label"]) -> set[str]:
    """The keywords, or the labels, a new tag may not take: the user's tags' and those their
    accounts keep Handled as."""
    column = Tag.keyword if kind == "keyword" else Tag.label
    taken = set(db.scalars(select(column).where(Tag.user_id == user_id)))
    taken |= {m.name for m in handled_marks(db, user_id).values() if m.kind == kind}
    return taken


def _free_label(name: str, taken: Iterable[str]) -> str:
    """``name``, or ``name 2``, ``name 3``… when another tag (renamed since) or Handled keeps
    it: Gmail compares labels ignoring case, so two tags of one label would be one."""
    folded = {label.casefold() for label in taken}
    label, number = name, 1
    while label.casefold() in folded:
        number += 1
        label = f"{name} {number}"
    return label


def create(db: Session, user_id: int, name: str, colour: Colour, *, via: Via = "web") -> Tag:
    """A new tag, last in the order, kept as a keyword made from its name and a label of it."""
    _lock(db, user_id)
    count = db.scalar(select(func.count()).where(Tag.user_id == user_id)) or 0
    if count >= MAX_USER_TAGS:
        message = f"You have {MAX_USER_TAGS} tags already: delete one first."
        raise Refusal("conflict", "too_many", message)
    named = _name(name)
    row = Tag(
        user_id=user_id,
        name=named,
        colour=colour,
        keyword=core.tag_keyword(named, _taken(db, user_id, "keyword")),
        label=_free_label(named, _taken(db, user_id, "label")),
        position=count,
    )
    db.add(row)
    _flush(db)
    db.commit()
    _log("tag_created", user_id, tag_id=row.id, via=via)
    return row


def create_or_find(
    db: Session, user_id: int, name: str, colour: Colour, *, via: Via
) -> tuple[Tag, bool]:
    """``create``, and True; or the user's tag of that name (any case) as it is, and False."""
    try:
        return create(db, user_id, name, colour, via=via), True
    except Refusal as refusal:
        if refusal.code not in ("tag_exists", "too_many"):
            raise
        wanted = _name(name).lower()
        held = next((tag for tag in tags_of(db, user_id) if tag.name.lower() == wanted), None)
        if held is None:
            raise
        return held, False


def change(
    db: Session, user_id: int, tag_id: int, *, name: str | None, colour: Colour | None
) -> Tag:
    """Renames or recolours the tag; its keyword and label stay."""
    _lock(db, user_id)
    row = owned(db, user_id, tag_id)
    if name is not None:
        row.name = _name(name)
    if colour is not None:
        row.colour = colour
    _flush(db)
    db.commit()
    _log("tag_changed", user_id, tag_id=row.id)
    return row


def using(db: Session, user_id: int, keyword: str) -> tuple[int, list[RuleSet]]:
    """How many of the user's rule sets have a filter naming the tag kept as ``keyword`` (any
    case), and the first ``MAX_IN_USE_LISTED`` of them by id."""
    named = func.jsonb_path_query_array(Filter.spec, text(f"'{_TAG_ARGS}'::jsonpath"))
    rows = db.execute(
        select(RuleSet, named)
        .join(Filter, Filter.rule_set_id == RuleSet.id)
        .where(RuleSet.user_id == user_id, func.jsonb_array_length(named) > 0)
        .order_by(RuleSet.id)
    )
    wanted = keyword.lower()
    found: dict[int, RuleSet] = {}
    for rule_set, keywords in rows:
        if any(isinstance(each, str) and each.lower() == wanted for each in keywords):
            found.setdefault(rule_set.id, rule_set)
    listed = list(found.values())
    return len(listed), listed[:MAX_IN_USE_LISTED]


def remove(db: Session, user_id: int, tag_id: int) -> None:
    """Deletes the tag, the rest closing up; ``tag_in_use`` while a filter names it. The mail
    keeps its keyword or label."""
    _lock(db, user_id)
    row = owned(db, user_id, tag_id)
    count, listed = using(db, user_id, row.keyword)
    if count:
        names = [f'"{clean_header(rule_set.name, 200)}"' for rule_set in listed]
        more = count - len(listed)
        written = " and ".join([", ".join(names), *([f"{more} more"] if more else [])])
        raise Refusal(
            "conflict",
            "tag_in_use",
            f"Filters use this tag in {written}. Change them first.",
            extra={"rule_sets": [{"id": each.id, "name": each.name} for each in listed]},
        )
    db.delete(row)
    db.flush()
    for position, kept in enumerate(tags_of(db, user_id)):
        kept.position = position
    db.commit()
    _log("tag_removed", user_id, tag_id=tag_id)


def reorder(db: Session, user_id: int, tag_ids: Sequence[int]) -> list[Tag]:
    """Puts the user's tags in the order of ``tag_ids``: every one, each once."""
    _lock(db, user_id)
    rows = {row.id: row for row in tags_of(db, user_id)}
    if len(tag_ids) != len(rows) or set(tag_ids) != rows.keys():
        raise Refusal("invalid", "invalid_order", "List every one of your tags, each once.")
    for position, tag_id in enumerate(tag_ids):
        rows[tag_id].position = position
    db.commit()
    _log("tags_reordered", user_id)
    return tags_of(db, user_id)


def ids_of(tags: Sequence[Tag], keywords: Iterable[str]) -> list[int]:
    """The ids of ``tags`` (in their order) kept as ``keywords``, as mailroom-core names those a
    message holds."""
    lowered = {keyword.lower() for keyword in keywords}
    return [tag.id for tag in tags if tag.keyword.lower() in lowered]


def names_in(query: SearchQuery | None) -> list[str]:
    """The tag names a search gives (``tag:``), as written."""
    if query is None:
        return []
    names = [key.keyword for key in query.tags if key.by_name]
    if query.where is not None:
        names += [str(term.value) for term, _ in search_terms(query.where) if term.field == "tag"]
    return names


def check_named(db: Session, user_id: int, query: SearchQuery | None) -> None:
    """``unknown_tag`` when a search names a tag that is none of the user's."""
    names = names_in(query)
    if not names:
        return
    known = {tag.name.lower() for tag in tags_of(db, user_id)}
    unknown = next((name for name in names if name.lower() not in known), None)
    if unknown is not None:
        message = f'No tag is named "{clean_header(unknown, 100)}".'
        raise Refusal("invalid", "unknown_tag", message)


def names_by_keyword(tags: Sequence[Tag] | None) -> dict[str, str]:
    """Each tag's name by its keyword in lower case, as mailroom-core's texts name tags; empty
    when the tags could not be read."""
    return {tag.keyword.lower(): tag.name for tag in tags or ()}


def ids_named(tags: Sequence[Tag], names: Iterable[str]) -> list[int]:
    """The ids of the ``tags`` named ``names`` (any case), in their order; ``unknown_tag`` for a
    name that is none of theirs."""
    by_name = {tag.name.lower(): tag.id for tag in tags}
    ids = []
    for name in names:
        found = by_name.get(name.strip().lower())
        if found is None:
            message = f'No tag is named "{clean_header(name, 100)}".'
            raise Refusal("invalid", "unknown_tag", message)
        ids.append(found)
    return ids


def gmail_labels(tags: Sequence[Tag]) -> set[str]:
    """The labels ``tags`` are kept as on Gmail, folded: left out of the folder list there."""
    return {tag.label.casefold() for tag in tags}
