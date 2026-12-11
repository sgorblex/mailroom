"""The user's quick views (``app.quick_view``; ``docs/requirements/mail-client.md``, *Quick
views*): named ways of looking at a list, each a filter (``filter_lines``), an order and the parts
its rows show, which the web client switches between above any list of mail. One is offered above
every list, or only above chosen ones (its ``QuickViewPlace``s: folders, saved views, built-in
views); a list may have one as its default. A list's reads name the quick view they read with.

A folder's place follows the folder renamed and goes with it deleted or with its account (called
where the saved views follow them), a saved view's goes with the view; a quick view offered above
chosen lists only goes with the last of them (``drop_placeless``), as nothing would show it any
more. Apart from ``saved_views``, which reads through the mail service, so the service and the
account removal can call it."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal, get_args

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from mailroom.errors import Refusal
from mailroom.filters.folders import segments, under
from mailroom.mail.filter_lines import checked
from mailroom.models import QuickView, QuickViewPlace, SavedView, User

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable, Sequence

    from sqlalchemy import ColumnElement
    from sqlalchemy.orm import Session

    from mailroom.auth.users import BuiltInView

logger = logging.getLogger(__name__)

RowPart = Literal[
    "sender", "preview", "date", "folder", "attachment", "answered", "star", "handled"
]
"""What a quick view may leave out of a row; its subject, and whether it is read, always show.
``folder``: the account and folder a row of several names; ``answered``: the replied and forwarded
marks."""
ROW_PARTS: Final[tuple[RowPart, ...]] = get_args(RowPart)
MAX_QUICK_VIEWS: Final = 100
"""Of one user."""
MAX_PLACES: Final = 100
"""Of one quick view."""
MAX_NAME: Final = 100
_NAME_CONSTRAINT: Final = "uq_quick_view_user_id"


@dataclass(frozen=True, slots=True)
class Place:
    """A list: a folder of an account, or a view (a saved view's id, or a built-in one)."""

    account: int | None = None
    folder: str | None = None
    view: int | BuiltInView | None = None

    @classmethod
    def of(cls, row: QuickViewPlace) -> Place:
        if row.folder is not None:
            return cls(account=row.account_id, folder=row.folder)
        built_in: BuiltInView | None = row.built_in_view  # type: ignore[assignment]
        return cls(view=row.saved_view_id if built_in is None else built_in)

    def row(self, quick_view: QuickView, *, is_default: bool) -> QuickViewPlace:
        return QuickViewPlace(
            user_id=quick_view.user_id,
            quick_view_id=quick_view.id,
            account_id=self.account,
            folder=self.folder,
            saved_view_id=self.view if isinstance(self.view, int) else None,
            built_in_view=self.view if isinstance(self.view, str) else None,
            is_default=is_default,
        )


@dataclass(frozen=True, slots=True)
class Shown:
    """A quick view with the lists it is offered above (None: every one) and is the default of."""

    quick_view: QuickView
    places: list[Place] | None
    default_in: list[Place]


@dataclass(frozen=True, slots=True)
class DefaultHere:
    """Whether a quick view is to be ``place``'s default."""

    place: Place
    on: bool


def _log(event: str, user_id: int, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, **extra})


def _path(folder: str) -> str:
    return "INBOX" if folder.upper() == "INBOX" else folder


def _rows(db: Session, user_id: int) -> list[QuickView]:
    query = select(QuickView).where(QuickView.user_id == user_id)
    return list(db.scalars(query.order_by(QuickView.position, QuickView.id)))


def lock(db: Session, user_id: int) -> None:
    """One change of the user's quick views at a time: their names, order and defaults are kept
    across rows."""
    db.execute(select(User.id).where(User.id == user_id).with_for_update())


def quick_views_of(db: Session, user_id: int) -> list[Shown]:
    """The user's quick views in their order."""
    places: dict[int, list[QuickViewPlace]] = {}
    query = select(QuickViewPlace).where(QuickViewPlace.user_id == user_id)
    for place in db.scalars(query.order_by(QuickViewPlace.id)):
        places.setdefault(place.quick_view_id, []).append(place)
    return [
        Shown(
            row,
            None if row.everywhere else [Place.of(place) for place in places.get(row.id, [])],
            [Place.of(place) for place in places.get(row.id, []) if place.is_default],
        )
        for row in _rows(db, user_id)
    ]


def _shown(db: Session, user_id: int, quick_view_id: int) -> Shown:
    return next(s for s in quick_views_of(db, user_id) if s.quick_view.id == quick_view_id)


def owned(db: Session, user_id: int, quick_view_id: int) -> QuickView:
    """The user's quick view, or ``not_found``."""
    row = db.scalar(
        select(QuickView).where(QuickView.id == quick_view_id, QuickView.user_id == user_id)
    )
    if row is None:
        raise Refusal("not_found", "quick_view_not_found", "No such quick view.", coded=True)
    return row


def asked(db: Session, user_id: int, quick_view_id: int | None) -> QuickView | None:
    """The quick view a read names (``owned``); None for none."""
    return None if quick_view_id is None else owned(db, user_id, quick_view_id)


def _name(name: str) -> str:
    kept = name.strip()
    if not kept:
        raise Refusal("invalid", "invalid_argument", "Give the quick view a name.")
    return kept


def _name_taken() -> Refusal:
    message = "Another of your quick views has that name."
    return Refusal("conflict", "quick_view_name_taken", message)


def _line(query: str | None) -> str | None:
    """The filter as kept: None for a blank one; ``checked`` otherwise."""
    return None if query is None or not query.strip() else checked(query)


def _own_places(
    db: Session, user_id: int, accounts: Collection[int], places: Iterable[Place]
) -> list[Place]:
    """``places`` each once, INBOX in capitals; ``not_found`` for an account or a saved view that
    is not the user's. A folder is not looked up, as in a saved view."""
    kept = list(
        dict.fromkeys(
            place if place.folder is None else Place(place.account, _path(place.folder))
            for place in places
        )
    )
    if any(place.account is not None and place.account not in accounts for place in kept):
        raise Refusal("not_found", "not_found", "No such account.", coded=True)
    views = {place.view for place in kept if isinstance(place.view, int)}
    if views:
        query = select(SavedView.id).where(SavedView.user_id == user_id, SavedView.id.in_(views))
        if set(db.scalars(query)) != views:
            raise Refusal("not_found", "view_not_found", "No such view.", coded=True)
    return kept


def _at(user_id: int, place: Place) -> list[ColumnElement[bool]]:
    """The places' rows of the user's that are ``place``."""
    row = QuickViewPlace
    where = [row.user_id == user_id]
    if place.folder is not None:
        return [*where, row.account_id == place.account, row.folder == place.folder]
    if isinstance(place.view, int):
        return [*where, row.saved_view_id == place.view]
    return [*where, row.built_in_view == place.view]


def _clear_default(db: Session, user_id: int, place: Place) -> None:
    """``place`` without a default, its rows kept where they say a quick view is offered there."""
    for row in db.scalars(
        select(QuickViewPlace).where(*_at(user_id, place), QuickViewPlace.is_default)
    ):
        row.is_default = False
    db.flush()
    _tidy(db, user_id)


def _tidy(db: Session, user_id: int) -> None:
    """Drops the rows that say nothing: of a quick view offered everywhere, all but defaults."""
    everywhere = select(QuickView.id).where(QuickView.user_id == user_id, QuickView.everywhere)
    db.execute(
        delete(QuickViewPlace).where(
            QuickViewPlace.user_id == user_id,
            ~QuickViewPlace.is_default,
            QuickViewPlace.quick_view_id.in_(everywhere),
        )
    )


def _make_default(db: Session, quick_view: QuickView, place: Place) -> None:
    """``quick_view`` as ``place``'s default, in place of the one it had; offered there too."""
    user_id = quick_view.user_id
    _clear_default(db, user_id, place)
    mine = QuickViewPlace.quick_view_id == quick_view.id
    row = db.scalar(select(QuickViewPlace).where(*_at(user_id, place), mine))
    if row is None:
        held = db.scalar(select(func.count()).select_from(QuickViewPlace).where(mine)) or 0
        if not quick_view.everywhere and held >= MAX_PLACES:
            message = f"The quick view is offered above {MAX_PLACES} lists already: offer it "
            raise Refusal("invalid", "too_many_places", message + "everywhere, or drop one first.")
        db.add(place.row(quick_view, is_default=True))
    else:
        row.is_default = True
    db.flush()


def _offer(db: Session, quick_view: QuickView, places: Sequence[Place] | None) -> None:
    """Offers ``quick_view`` above ``places`` only (None: everywhere), the default still of those
    of them it was the default of."""
    rows = list(
        db.scalars(select(QuickViewPlace).where(QuickViewPlace.quick_view_id == quick_view.id))
    )
    held = {Place.of(row): row for row in rows}
    quick_view.everywhere = places is None
    if places is not None:
        for place, row in held.items():
            if place not in places:
                db.delete(row)
        db.add_all(place.row(quick_view, is_default=False) for place in places if place not in held)
    db.flush()
    _tidy(db, quick_view.user_id)


def _default_here(
    db: Session, quick_view: QuickView, accounts: Collection[int], here: DefaultHere
) -> None:
    [place] = _own_places(db, quick_view.user_id, accounts, [here.place])
    if here.on:
        _make_default(db, quick_view, place)
        return
    mine = QuickViewPlace.quick_view_id == quick_view.id
    query = select(QuickViewPlace).where(*_at(quick_view.user_id, place), mine)
    row = db.scalar(query)
    if row is not None and row.is_default:
        _clear_default(db, quick_view.user_id, place)


def _flush_named(db: Session) -> None:
    """Writes the row, ``quick_view_name_taken`` when another of the user's has its name."""
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        if _NAME_CONSTRAINT not in str(error.orig):
            raise
        raise _name_taken() from None


def create(
    db: Session,
    user_id: int,
    accounts: Collection[int],
    name: str,
    *,
    query: str | None = None,
    oldest_first: bool = False,
    hidden: Collection[RowPart] = (),
    places: Sequence[Place] | None = None,
    default_here: DefaultHere | None = None,
) -> Shown:
    """A new quick view, last in the order, offered above ``places`` (None: everywhere)."""
    lock(db, user_id)
    count = db.scalar(select(func.count()).where(QuickView.user_id == user_id)) or 0
    if count >= MAX_QUICK_VIEWS:
        message = f"You have {MAX_QUICK_VIEWS} quick views already: delete one first."
        raise Refusal("invalid", "too_many_quick_views", message)
    chosen = None if places is None else _own_places(db, user_id, accounts, places)
    row = QuickView(
        user_id=user_id,
        name=_name(name),
        query=_line(query),
        oldest_first=oldest_first,
        hidden=[part for part in ROW_PARTS if part in hidden],
        everywhere=True,
        position=count,
    )
    db.add(row)
    _flush_named(db)
    if chosen is not None:
        _offer(db, row, chosen)
    if default_here is not None:
        _default_here(db, row, accounts, default_here)
    db.commit()
    _log("quick_view_created", user_id, quick_view_id=row.id)
    return _shown(db, user_id, row.id)


@dataclass(frozen=True, slots=True)
class Change:
    """What to change of a quick view: each field None to leave as it is (``query`` blank: no
    filter), and where it is offered, ``everywhere`` or above ``places`` only."""

    name: str | None = None
    query: str | None = None
    oldest_first: bool | None = None
    hidden: Collection[RowPart] | None = None
    everywhere: bool = False
    places: Sequence[Place] | None = None
    default_here: DefaultHere | None = None


def change(
    db: Session, user_id: int, accounts: Collection[int], quick_view_id: int, to: Change
) -> Shown:
    lock(db, user_id)
    row = owned(db, user_id, quick_view_id)
    if to.name is not None:
        row.name = _name(to.name)
    if to.query is not None:
        row.query = _line(to.query)
    if to.oldest_first is not None:
        row.oldest_first = to.oldest_first
    if to.hidden is not None:
        row.hidden = [part for part in ROW_PARTS if part in to.hidden]
    _flush_named(db)
    if to.everywhere:
        _offer(db, row, None)
    elif to.places is not None:
        _offer(db, row, _own_places(db, user_id, accounts, to.places))
    if to.default_here is not None:
        _default_here(db, row, accounts, to.default_here)
    db.commit()
    _log("quick_view_changed", user_id, quick_view_id=row.id)
    return _shown(db, user_id, row.id)


def remove(db: Session, user_id: int, quick_view_id: int) -> None:
    """Delete the quick view; the rest close up, and a list it was the default of has none."""
    lock(db, user_id)
    db.delete(owned(db, user_id, quick_view_id))
    db.flush()
    _close_up(db, user_id)
    db.commit()
    _log("quick_view_removed", user_id, quick_view_id=quick_view_id)


def _close_up(db: Session, user_id: int) -> None:
    for position, row in enumerate(_rows(db, user_id)):
        row.position = position


def reorder(db: Session, user_id: int, quick_view_ids: Sequence[int]) -> list[Shown]:
    """Put the user's quick views in the order of ``quick_view_ids``: every one, each once."""
    lock(db, user_id)
    rows = {row.id: row for row in _rows(db, user_id)}
    if len(quick_view_ids) != len(rows) or set(quick_view_ids) != rows.keys():
        message = "List every one of your quick views, each once."
        raise Refusal("invalid", "invalid_order", message)
    for position, quick_view_id in enumerate(quick_view_ids):
        rows[quick_view_id].position = position
    db.commit()
    _log("quick_views_reordered", user_id)
    return quick_views_of(db, user_id)


def set_default(
    db: Session, user_id: int, accounts: Collection[int], place: Place, quick_view_id: int | None
) -> list[Shown]:
    """Makes the quick view ``place``'s default, offered there too; None: no default."""
    lock(db, user_id)
    [kept] = _own_places(db, user_id, accounts, [place])
    if quick_view_id is None:
        _clear_default(db, user_id, kept)
    else:
        _make_default(db, owned(db, user_id, quick_view_id), kept)
    db.commit()
    _log("quick_view_default_set", user_id, quick_view_id=quick_view_id)
    return quick_views_of(db, user_id)


def drop_placeless(db: Session, user_id: int) -> None:
    """Deletes the quick views offered above chosen lists that are all gone, the rest closing up.
    Not committed."""
    db.flush()
    placed = select(QuickViewPlace.quick_view_id).where(QuickViewPlace.user_id == user_id)
    gone = db.execute(
        delete(QuickView)
        .where(QuickView.user_id == user_id, ~QuickView.everywhere, QuickView.id.not_in(placed))
        .returning(QuickView.id)
    ).all()
    if gone:
        _close_up(db, user_id)


def _of_account(db: Session, user_id: int, account_id: int) -> list[QuickViewPlace]:
    return list(
        db.scalars(
            select(QuickViewPlace).where(
                QuickViewPlace.user_id == user_id, QuickViewPlace.account_id == account_id
            )
        )
    )


def rename_folder(
    db: Session, user_id: int, account_id: int, old: str, new: str, delimiter: str | None
) -> None:
    """The places of the account's folder ``old``, and of every folder under it, follow it
    renamed ``new``; those of a folder of the new name (one gone without Mailroom seeing it) give
    way. Not committed."""
    lock(db, user_id)
    gone = segments(old, delimiter)
    joiner = delimiter or ""
    rows = _of_account(db, user_id, account_id)
    moved: dict[int, str] = {}
    for row in rows:
        split = segments(row.folder or "", delimiter)
        if under(split, gone):
            moved[row.id] = _path(joiner.join([*segments(new, delimiter), *split[len(gone) :]]))
    taken = set(moved.values())
    for row in rows:
        if row.id not in moved and row.folder in taken:
            db.delete(row)
    db.flush()
    for row in rows:
        if row.id in moved:
            row.folder = moved[row.id]
    drop_placeless(db, user_id)


def forget_folder(
    db: Session, user_id: int, account_id: int, folder: str, delimiter: str | None
) -> None:
    """Drops the places of the account's deleted ``folder`` and of every folder under it. Not
    committed."""
    lock(db, user_id)
    gone = segments(folder, delimiter)
    for row in _of_account(db, user_id, account_id):
        if under(segments(row.folder or "", delimiter), gone):
            db.delete(row)
    drop_placeless(db, user_id)


def forget_account(db: Session, user_id: int, account_id: int) -> None:
    """Drops the places of the removed account's folders. Not committed."""
    lock(db, user_id)
    db.execute(
        delete(QuickViewPlace).where(
            QuickViewPlace.user_id == user_id, QuickViewPlace.account_id == account_id
        )
    )
    drop_placeless(db, user_id)
