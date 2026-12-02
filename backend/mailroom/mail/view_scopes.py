"""The saved views following what they read (``app.saved_view``;
``docs/requirements/mail-client.md``, *Views*): a folder renamed or deleted is followed by the
views' folders and by the ``in:`` of the saved searches whose ``account:`` names its account, as
the desktop-notification folders follow it (``mailroom.mail.notifications``), a search scoped
to the deleted folder alone going with it; a removed account leaves the views' folders, and its
saved searches go with it. A view keeping folders and a search follows as a view of folders: its
search names no folder or account. Apart from ``saved_views``, which reads through the mail
service, so the service and the account removal can call it."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select

from mailroom.filters.folders import segments, under
from mailroom.mail.search_syntax import (
    EVERY,
    SearchSyntaxError,
    named_accounts,
    parse_search,
    with_folder,
)
from mailroom.models import SavedView

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from sqlalchemy.orm import Session

    from mailroom_core.config import AccountConfig


def _reads_only(query: str, account_id: int, accounts: Sequence[AccountConfig]) -> bool:
    """Whether the saved search ``query`` reads ``account_id`` alone: its ``account:`` names it.
    One over every account names a path, not a folder of one account, and is left."""
    try:
        written = parse_search(query).account
    except SearchSyntaxError:
        return False
    return written is not None and named_accounts(written, accounts) == [account_id]


def _scoped(query: str) -> bool:
    """Whether the saved search ``query`` has an ``in:``."""
    try:
        return parse_search(query).folder is not None
    except SearchSyntaxError:
        return False


def _follow(
    db: Session,
    user_id: int,
    account_id: int,
    accounts: Sequence[AccountConfig],
    folder: str,
    delimiter: str | None,
    change: Callable[[list[str]], str | None],
) -> None:
    """Passes each of the user's views' paths of the account that is ``folder`` or under it, and
    each such ``in:`` of a saved search reading the account alone, to ``change``: its new path,
    or None to drop it. A view left with no folder stays, listing nothing (one keeping a search
    too keeps it, to be given folders again); a search left with no
    ``in:`` is deleted, never widened to INBOX, and the rest close up. Committed."""
    old = segments(folder, delimiter)

    def followed(path: str) -> str | None:
        split = segments(path, delimiter)
        return change(split[len(old) :]) if under(split, old) else path

    views = list(
        db.scalars(
            select(SavedView)
            .where(SavedView.user_id == user_id)
            .order_by(SavedView.position, SavedView.id)
            .with_for_update()
        )
    )
    kept: list[SavedView] = []
    for view in views:
        if view.sources is not None:
            sources = dict.fromkeys(
                (account, moved)
                for account, path in view.sources
                if (moved := followed(path) if account == account_id else path) is not None
            )
            listed = [[account, path] for account, path in sources]
            if listed != view.sources:
                view.sources = listed
        elif view.query is not None and _reads_only(view.query, account_id, accounts):
            query = with_folder(view.query, lambda path: path if path == EVERY else followed(path))
            if _scoped(view.query) and not _scoped(query):
                db.delete(view)
                continue
            view.query = query
        kept.append(view)
    _close_up(views, kept)
    db.commit()


def _close_up(views: Sequence[SavedView], kept: Sequence[SavedView]) -> None:
    """Numbers ``kept`` 0, 1, 2… once some of ``views``, in their order, were deleted."""
    if len(kept) != len(views):
        for position, view in enumerate(kept):
            view.position = position


def rename_folder(
    db: Session,
    user_id: int,
    account_id: int,
    accounts: Sequence[AccountConfig],
    old: str,
    new: str,
    delimiter: str | None,
) -> None:
    """The user's views follow the account's folder ``old``, and every folder under it, renamed
    ``new``."""
    joiner = delimiter or ""
    _follow(
        db,
        user_id,
        account_id,
        accounts,
        old,
        delimiter,
        lambda rest: joiner.join([*segments(new, delimiter), *rest]),
    )


def forget_folder(
    db: Session,
    user_id: int,
    account_id: int,
    accounts: Sequence[AccountConfig],
    folder: str,
    delimiter: str | None,
) -> None:
    """Drops the account's deleted ``folder``, and every folder under it, from the user's views,
    and the ``in:`` naming one from a saved search, which goes once it names no other folder."""
    _follow(db, user_id, account_id, accounts, folder, delimiter, lambda _rest: None)


def forget_account(
    db: Session, user_id: int, account_id: int, accounts: Sequence[AccountConfig]
) -> None:
    """Takes the account's folders out of the user's views, a view left with none listing
    nothing (its search, if it keeps one, kept), and deletes the saved searches reading it alone,
    as its rule sets go; the rest close up. ``accounts`` are the user's, the account still among
    them. Not committed."""
    views = list(
        db.scalars(
            select(SavedView)
            .where(SavedView.user_id == user_id)
            .order_by(SavedView.position, SavedView.id)
        )
    )
    kept: list[SavedView] = []
    for view in views:
        if (
            view.sources is None
            and view.query is not None
            and _reads_only(view.query, account_id, accounts)
        ):
            db.delete(view)
            continue
        if view.sources is not None:
            sources = [source for source in view.sources if source[0] != account_id]
            if len(sources) != len(view.sources):
                view.sources = sources
        kept.append(view)
    _close_up(views, kept)
