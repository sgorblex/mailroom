"""The user's default filters (``app.default_filter``; ``docs/requirements/mail-client.md``,
*Default filters*): a line of the search syntax, criteria only, kept for one folder of an account
or one saved view, which the web client asks a list's reads to apply (``filter_lines.applied``)
whenever that list opens, and a search started there. A folder's filter follows the folder renamed
and goes with it deleted or with its account (called where the views follow them); a view's goes
with the view (its foreign key), and every one with its user. Apart from ``saved_views``, which
reads through the mail service, so the service and the account removal can call it."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from mailroom.errors import Refusal
from mailroom.filters.folders import segments, under
from mailroom.mail.filter_lines import checked
from mailroom.models import DefaultFilter, SavedView

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

MAX_FILTERS: Final = 500
"""Of one user."""
_TOO_MANY: Final = f"You have {MAX_FILTERS} default filters already: clear one first."


def _path(folder: str) -> str:
    return "INBOX" if folder.upper() == "INBOX" else folder


def _log(event: str, user_id: int, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, **extra})


def filters_of(db: Session, user_id: int) -> list[DefaultFilter]:
    """The user's default filters, folders' first."""
    query = select(DefaultFilter).where(DefaultFilter.user_id == user_id)
    ordered = query.order_by(DefaultFilter.saved_view_id.nulls_first(), DefaultFilter.id)
    return list(db.scalars(ordered))


def folder_filter(db: Session, user_id: int, account_id: int, folder: str) -> str | None:
    """The folder's default filter; None when it has none."""
    return db.scalar(
        select(DefaultFilter.query).where(
            DefaultFilter.user_id == user_id,
            DefaultFilter.account_id == account_id,
            DefaultFilter.folder == _path(folder),
        )
    )


def view_filter(db: Session, user_id: int, view_id: int) -> str | None:
    """The saved view's default filter; None when it has none (or the view is not the user's)."""
    return db.scalar(
        select(DefaultFilter.query).where(
            DefaultFilter.user_id == user_id, DefaultFilter.saved_view_id == view_id
        )
    )


def _own_view(db: Session, user_id: int, view_id: int) -> None:
    """``not_found`` for a saved view that is not the user's."""
    query = select(SavedView.id).where(SavedView.id == view_id, SavedView.user_id == user_id)
    if db.scalar(query) is None:
        raise Refusal("not_found", "view_not_found", "No such view.")


def _room(db: Session, user_id: int) -> None:
    count = db.scalar(select(func.count()).where(DefaultFilter.user_id == user_id)) or 0
    if count >= MAX_FILTERS:
        raise Refusal("invalid", "too_many_default_filters", _TOO_MANY)


def set_folder_filter(
    db: Session, user_id: int, accounts: Sequence[int], account_id: int, folder: str, line: str
) -> DefaultFilter:
    """Sets the folder's default filter, in place of the one it had; ``not_found`` for an
    account that is not the user's."""
    if account_id not in accounts:
        raise Refusal("not_found", "not_found", "No such account.", coded=True)
    kept = checked(line)
    path = _path(folder)
    if folder_filter(db, user_id, account_id, path) is None:
        _room(db, user_id)
    statement = (
        insert(DefaultFilter)
        .values(user_id=user_id, account_id=account_id, folder=path, query=kept)
        .on_conflict_do_update(
            index_elements=["user_id", "account_id", "folder"],
            set_={"query": kept, "updated_at": func.now()},
        )
        .returning(DefaultFilter.id)
    )
    row_id = db.execute(statement).scalar_one()
    db.commit()
    _log("default_filter_set", user_id, account_id=account_id)
    return _row(db, row_id)


def set_view_filter(db: Session, user_id: int, view_id: int, line: str) -> DefaultFilter:
    """Sets the saved view's default filter, in place of the one it had; ``not_found`` for a
    view that is not the user's."""
    _own_view(db, user_id, view_id)
    kept = checked(line)
    if view_filter(db, user_id, view_id) is None:
        _room(db, user_id)
    statement = (
        insert(DefaultFilter)
        .values(user_id=user_id, saved_view_id=view_id, query=kept)
        .on_conflict_do_update(
            index_elements=["saved_view_id"], set_={"query": kept, "updated_at": func.now()}
        )
        .returning(DefaultFilter.id)
    )
    row_id = db.execute(statement).scalar_one()
    db.commit()
    _log("default_filter_set", user_id, view_id=view_id)
    return _row(db, row_id)


def _row(db: Session, row_id: int) -> DefaultFilter:
    row = db.get(DefaultFilter, row_id, populate_existing=True)
    assert row is not None
    return row


def clear_folder_filter(
    db: Session, user_id: int, accounts: Sequence[int], account_id: int, folder: str
) -> None:
    """Clears the folder's default filter, if it has one; ``not_found`` for an account that is
    not the user's, as ``set_folder_filter``."""
    if account_id not in accounts:
        raise Refusal("not_found", "not_found", "No such account.", coded=True)
    db.execute(
        delete(DefaultFilter).where(
            DefaultFilter.user_id == user_id,
            DefaultFilter.account_id == account_id,
            DefaultFilter.folder == _path(folder),
        )
    )
    db.commit()
    _log("default_filter_cleared", user_id, account_id=account_id)


def clear_view_filter(db: Session, user_id: int, view_id: int) -> None:
    """Clears the saved view's default filter, if it has one; ``not_found`` for a view that is
    not the user's."""
    _own_view(db, user_id, view_id)
    db.execute(
        delete(DefaultFilter).where(
            DefaultFilter.user_id == user_id, DefaultFilter.saved_view_id == view_id
        )
    )
    db.commit()
    _log("default_filter_cleared", user_id, view_id=view_id)


def _of_folder(db: Session, user_id: int, account_id: int) -> list[DefaultFilter]:
    return list(
        db.scalars(
            select(DefaultFilter)
            .where(DefaultFilter.user_id == user_id, DefaultFilter.account_id == account_id)
            .with_for_update()
        )
    )


def rename_folder(
    db: Session, user_id: int, account_id: int, old: str, new: str, delimiter: str | None
) -> None:
    """The account's filters of ``old``, and of every folder under it, follow it renamed
    ``new``; a filter kept for a folder of the new name (one gone without Mailroom seeing it)
    gives way. Not committed."""
    gone = segments(old, delimiter)
    joiner = delimiter or ""
    rows = _of_folder(db, user_id, account_id)
    moved: dict[int, str] = {}
    for row in rows:
        split = segments(row.folder or "", delimiter)
        if under(split, gone):
            moved[row.id] = _path(joiner.join([*segments(new, delimiter), *split[len(gone) :]]))
    if not moved:
        return
    taken = set(moved.values())
    for row in rows:
        if row.id not in moved and row.folder in taken:
            db.delete(row)
    db.flush()
    for row in rows:
        if row.id in moved:
            row.folder = moved[row.id]


def forget_folder(
    db: Session, user_id: int, account_id: int, folder: str, delimiter: str | None
) -> None:
    """Drops the account's filters of the deleted ``folder`` and of every folder under it. Not
    committed."""
    gone = segments(folder, delimiter)
    for row in _of_folder(db, user_id, account_id):
        if under(segments(row.folder or "", delimiter), gone):
            db.delete(row)


def forget_account(db: Session, user_id: int, account_id: int) -> None:
    """Drops the removed account's folders' filters. Not committed."""
    db.execute(
        delete(DefaultFilter).where(
            DefaultFilter.user_id == user_id, DefaultFilter.account_id == account_id
        )
    )
