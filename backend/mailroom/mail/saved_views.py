"""The user's saved views (``app.saved_view``; ``docs/requirements/mail-client.md``, *Views*):
some folders of any of their accounts, a search in the search syntax, or both (that search in
those folders only), named and ordered in the sidebar, and the built-in views, which are no
rows: *All inboxes* (INBOX of every account, with its subfolders or without) and the views by
folder role (*All sent*, *All drafts*, *All archive*, *All junk*, *All trash*: that folder of
every account). Each is read from the mail index
(``service.view_messages``); a view by role reads its folders off the index live. Which built-in
views the sidebar shows is the user's (``user.shown_views``).
A folder renamed or deleted, or an account removed, is followed by the views
(``mailroom.mail.view_scopes``); the views go with their user."""

from __future__ import annotations

import logging
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final, Literal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from mailroom.accounts.service import account_not_found
from mailroom.auth.users import BUILT_IN_VIEWS, BuiltInView
from mailroom.database import release_connection
from mailroom.errors import Refusal
from mailroom.mail import quick_views, service
from mailroom.mail.index.reads import inbox_subfolders
from mailroom.mail.search_syntax import SearchSyntaxError, parse_search
from mailroom.models import SavedView
from mailroom_core.mail import SearchQuery, Source

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom.mail.search_syntax import ParsedSearch

logger = logging.getLogger(__name__)

type AllInboxes = Literal["all_inboxes"]
ALL_INBOXES: Final[AllInboxes] = "all_inboxes"
type RoleViewKey = Literal["all_sent", "all_drafts", "all_archive", "all_junk", "all_trash"]
type ViewKey = int | BuiltInView
"""A saved view's id, or a built-in view."""
ROLE_VIEWS: Final[Mapping[str, service.ViewRole]] = {
    "all_sent": "sent",
    "all_drafts": "drafts",
    "all_archive": "archive",
    "all_junk": "junk",
    "all_trash": "trash",
}
"""The built-in views by folder role, each that folder of every account, in the sidebar's order."""
BUILT_IN: Final = BUILT_IN_VIEWS
"""The built-in views, in the sidebar's order; which the sidebar shows is the user's
(``mailroom.auth.users.shown_views``)."""
MAX_VIEWS: Final = 100
"""Of one user."""
MAX_SOURCES: Final = 100
"""Folders of one view."""
MAX_NAME: Final = 100
_NAME_CONSTRAINT: Final = "uq_saved_view_user_id"
_SCOPE_IN_SOURCES: Final = (
    "A view's folders say where its search reads: give the search no in: or account:."
)
_NOTHING: Final = "Give the view folders, a search, or both."


def _path(folder: str) -> str:
    return "INBOX" if folder.upper() == "INBOX" else folder


def _log(event: str, user_id: int, **extra: object) -> None:
    logger.info(event, extra={"event": event, "user_id": user_id, **extra})


def views_of(db: Session, user_id: int) -> list[SavedView]:
    """The user's views in their order."""
    query = select(SavedView).where(SavedView.user_id == user_id)
    return list(db.scalars(query.order_by(SavedView.position, SavedView.id)))


def owned_view(db: Session, user_id: int, view_id: int, *, lock: bool = False) -> SavedView:
    """The user's view, or ``not_found``; its row ``lock``ed until the commit, for a change."""
    query = select(SavedView).where(SavedView.id == view_id, SavedView.user_id == user_id)
    view = db.scalar(query.with_for_update() if lock else query)
    if view is None:
        raise Refusal("not_found", "view_not_found", "No such view.")
    return view


def _name(name: str) -> str:
    kept = name.strip()
    if not kept:
        raise Refusal("invalid", "invalid_argument", "Give the view a name.")
    return kept


def _sources(sources: Sequence[tuple[int, str]], accounts: Sequence[int]) -> list[list[Any]]:
    """``sources`` as stored, each once, INBOX in capitals; ``not_found`` for an account that is
    not the user's."""
    for account_id, _ in sources:
        if account_id not in accounts:
            raise account_not_found(coded=True)
    kept = dict.fromkeys((account_id, _path(folder)) for account_id, folder in sources)
    return [[account_id, folder] for account_id, folder in kept]


def _parsed(query: str) -> ParsedSearch:
    try:
        return parse_search(query)
    except SearchSyntaxError as error:
        raise error.refusal() from None


def _query_refused(message: str, **extra: object) -> Refusal:
    """A view's search refused (``invalid_argument``), ``field`` naming it for the client."""
    return Refusal("invalid", "invalid_argument", message, extra={"field": "query", **extra})


def _own_number(parsed: ParsedSearch, accounts: Sequence[int]) -> None:
    """Refuses (``not_found``) an ``account:`` naming by its number an account not among
    ``accounts``, which would read nothing."""
    written = parsed.account
    if (
        written is not None
        and written.isascii()
        and written.isdigit()
        and int(written) not in accounts
    ):
        raise account_not_found(coded=True)


def _query(query: str, accounts: Sequence[int], *, in_sources: bool = False) -> str:
    """``query`` once it parses, the index can answer it (no text) and an account number in it
    is the user's; ``in_sources``, read in the view's folders, it names no ``in:`` or
    ``account:``."""
    try:
        parsed = parse_search(query)
    except SearchSyntaxError as error:
        raise _query_refused(error.message, syntax=error.code) from None
    if parsed.query().reads_text():
        raise _query_refused(service.TEXT_REFUSED)
    if in_sources and (parsed.folder is not None or parsed.account is not None):
        raise _query_refused(_SCOPE_IN_SOURCES)
    _own_number(parsed, accounts)
    return query.strip()


def _criteria(sources: Sequence[tuple[int, str]] | None, query: str | None) -> str | None:
    """``query`` as given; None for a blank one beside ``sources``: no criteria, the folders read
    whole, as a blank search alone reads its scope whole."""
    if sources is not None and query is not None and not query.strip():
        return None
    return query


def _subfolders(query: str | None, subfolders: bool) -> bool:
    """Whether a search reads its folder's subfolders too; ``invalid_argument`` for folders or
    for a search of every folder (``in:*``), whose subfolders are in already."""
    if not subfolders:
        return False
    if query is None:
        msg = "Only a search takes in its folder's subfolders: a view's folders are its own."
        raise Refusal("invalid", "invalid_argument", msg)
    if _parsed(query).folder == service.ALL_FOLDERS:
        raise Refusal("invalid", "invalid_argument", "A search of every folder has no subfolders.")
    return True


def _name_taken() -> Refusal:
    return Refusal("conflict", "view_name_taken", "Another of your views has that name.")


def _check_name(db: Session, user_id: int, name: str, view_id: int | None = None) -> None:
    query = select(SavedView.id).where(SavedView.user_id == user_id, SavedView.name == name)
    if view_id is not None:
        query = query.where(SavedView.id != view_id)
    if db.scalar(query) is not None:
        raise _name_taken()


def _commit(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        if _NAME_CONSTRAINT not in str(error.orig):
            raise
        raise _name_taken() from None


def create_view(
    db: Session,
    user_id: int,
    accounts: Sequence[int],
    name: str,
    *,
    sources: Sequence[tuple[int, str]] | None = None,
    query: str | None = None,
    subfolders: bool = False,
) -> SavedView:
    """A new view, last in the order: ``sources``, ``query``, or both (the search read in those
    folders only); a search with ``subfolders`` reads its folder's (or each of ``sources``')
    subfolders too."""
    if sources is None and query is None:
        raise Refusal("invalid", "invalid_argument", _NOTHING)
    query = _criteria(sources, query)
    name = _name(name)
    count = db.scalar(select(func.count()).where(SavedView.user_id == user_id)) or 0
    if count >= MAX_VIEWS:
        msg = f"You have {MAX_VIEWS} views already: delete one first."
        raise Refusal("invalid", "too_many_views", msg)
    _check_name(db, user_id, name)
    view = SavedView(
        user_id=user_id,
        name=name,
        sources=None if sources is None else _sources(sources, accounts),
        query=None if query is None else _query(query, accounts, in_sources=sources is not None),
        subfolders=_subfolders(query, subfolders),
        position=count,
    )
    db.add(view)
    _commit(db)
    _log("view_created", user_id, view_id=view.id)
    return view


def change_view(
    db: Session,
    user_id: int,
    accounts: Sequence[int],
    view_id: int,
    *,
    name: str | None = None,
    sources: Sequence[tuple[int, str]] | None = None,
    query: str | None = None,
    subfolders: bool | None = None,
) -> SavedView:
    """Rename the view, or give it other folders, another search or both (which it then is: what
    is not given is dropped), with its folder's subfolders or without (``subfolders``, else
    without); or have its search take them in or not. Its row is locked, as ``view_scopes``
    locks the views it follows a folder change in, so neither's update is lost to the other's."""
    view = owned_view(db, user_id, view_id, lock=True)
    query = _criteria(sources, query)
    if name is not None:
        kept = _name(name)
        _check_name(db, user_id, kept, view.id)
        view.name = kept
    if sources is not None or query is not None:
        view.sources = None if sources is None else _sources(sources, accounts)
        view.query = (
            None if query is None else _query(query, accounts, in_sources=sources is not None)
        )
    if sources is not None or query is not None or subfolders is not None:
        view.subfolders = _subfolders(view.query, bool(subfolders))
    _commit(db)
    _log("view_changed", user_id, view_id=view.id)
    return view


def remove_view(db: Session, user_id: int, view_id: int) -> None:
    """Delete the view, and the quick views offered above it alone; the rest close up."""
    quick_views.lock(db, user_id)
    db.delete(owned_view(db, user_id, view_id))
    db.flush()
    for position, rest in enumerate(views_of(db, user_id)):
        rest.position = position
    quick_views.drop_placeless(db, user_id)
    db.commit()
    _log("view_removed", user_id, view_id=view_id)


def reorder_views(db: Session, user_id: int, view_ids: Sequence[int]) -> list[SavedView]:
    """Put the user's views in the order of ``view_ids``: every one of them, each once."""
    rows = {view.id: view for view in views_of(db, user_id)}
    if len(view_ids) != len(rows) or set(view_ids) != rows.keys():
        raise Refusal("invalid", "invalid_order", "List every one of your views, each once.")
    for position, view_id in enumerate(view_ids):
        rows[view_id].position = position
    db.commit()
    _log("views_reordered", user_id)
    return views_of(db, user_id)


def narrowed(
    query: SearchQuery | None, *, unread: bool, flagged: bool, has_attachment: bool
) -> SearchQuery | None:
    """``query`` narrowed by the quick filters on (each one's criterion set to true), as a
    folder's list is; None when it asks for read mail only and ``unread`` is on: nothing
    matches."""
    if not (unread or flagged or has_attachment):
        return query
    base = query or SearchQuery()
    if unread and base.unread is False:
        return None
    return replace(
        base,
        unread=True if unread else base.unread,
        flagged=True if flagged else base.flagged,
        has_attachment=True if has_attachment else base.has_attachment,
    )


@dataclass(frozen=True, slots=True)
class RoleView:
    """A built-in view by folder role: that folder of every account."""

    key: RoleViewKey
    role: service.ViewRole


type Shown = SavedView | RoleView | None
"""A view to read: a saved one, one by role, or (None) *All inboxes*."""


def shown_view(db: Session, user_id: int, key: ViewKey, *, subfolders: bool) -> Shown:
    """The view ``key`` names (None: *All inboxes*); ``not_found`` for one that is not the
    user's, ``invalid_argument`` for another than *All inboxes* with ``subfolders``: its folders
    are its own."""
    if key == ALL_INBOXES:
        return None
    view = RoleView(key, ROLE_VIEWS[key]) if isinstance(key, str) else owned_view(db, user_id, key)
    if subfolders:
        raise Refusal("invalid", "invalid_argument", "Only All inboxes takes in subfolders.")
    return view


def view_tag(key: ViewKey) -> str:
    """How a cursor names the view it was read in."""
    return str(key)


@dataclass(frozen=True, slots=True)
class Searched:
    """The folders a search in a view reads; among them the Gmail All Mail folders read as *All
    archive* (``service.RoleSources``), which the search reads so too; ``subfolders``: each with
    its subfolders, as a saved view keeping them reads them."""

    sources: list[Source]
    archives: set[Source]
    subfolders: bool = False


def searched_folders(
    ctx: AppContext,
    db: Session,
    user_id: int,
    key: ViewKey,
    *,
    subfolders: bool = False,
    via: Via = "web",
) -> Searched:
    """The folders of the view, which a search in it reads (of a view keeping folders and a
    search, its folders: its criteria are the caller's to ask for, as the web's box starts with
    them); ``invalid_argument`` for a view that is a search alone: search with its terms."""
    view = shown_view(db, user_id, key, subfolders=subfolders)
    if isinstance(view, SavedView) and view.sources is None:
        msg = "That view is a search: search with its terms instead."
        raise Refusal("invalid", "invalid_argument", msg)
    release_connection(db)
    if isinstance(view, RoleView):
        found = service.role_view_sources(ctx, user_id, view.role, via=via)
        return Searched(found.sources, found.archives)
    sources, _ = reading(ctx, db, user_id, view, subfolders=subfolders, via=via)
    return Searched(sources, set(), isinstance(view, SavedView) and view.subfolders)


def _inboxes(ctx: AppContext, db: Session, user_id: int, *, subfolders: bool) -> list[Source]:
    """*All inboxes*' folders: INBOX of every account, with ``subfolders`` each one's subfolders
    the index knows of. No server is asked."""
    accounts = service.account_ids(ctx, user_id)
    under = inbox_subfolders(db, user_id, accounts) if subfolders else {}
    release_connection(db)
    return [
        Source(account, folder)
        for account in accounts
        for folder in ("INBOX", *under.get(account, ()))
    ]


def reading(
    ctx: AppContext,
    db: Session,
    user_id: int,
    view: Shown,
    *,
    subfolders: bool = False,
    via: Via = "web",
) -> tuple[list[Source], SearchQuery | None]:
    """What ``service.view_messages`` reads for ``view`` (None: *All inboxes*, with
    ``subfolders`` INBOX's subfolders too; a view by role, that folder of each account whose
    server could say, on Gmail All Mail for *All archive*). A view of folders reads them, its
    search (if it keeps one) as the criteria; a search alone reads
    ``in:``'s folder (``*``: every folder), else INBOX, of ``account:``'s account, else of
    every account, as ``POST /search`` does; ``not_found`` for an account that is not the
    user's. Only reads: ``db``'s connection goes back to the pool (``release_connection``), the
    caller's reads before included, and stays there as it returns, the accounts being loaded
    meanwhile."""
    release_connection(db)
    if view is None:
        return _inboxes(ctx, db, user_id, subfolders=subfolders), None
    if isinstance(view, RoleView):
        return service.role_view_sources(ctx, user_id, view.role, via=via).sources, None
    # Checked when saved; refused, not a failure, should the syntax have changed since.
    if view.sources is not None:
        sources = [Source(int(account), str(path)) for account, path in view.sources]
        return sources, None if view.query is None else _parsed(view.query).query()
    parsed = _parsed(view.query or "")
    folder = _path(parsed.folder or "INBOX")
    mine = service.account_ids(ctx, user_id)
    _own_number(parsed, mine)
    named = (
        service.ALL_ACCOUNTS
        if parsed.account is None
        else service.account_by_name(ctx, user_id, parsed.account)
    )
    accounts = [named] if isinstance(named, int) else mine
    return [Source(account, folder) for account in accounts], parsed.query()
