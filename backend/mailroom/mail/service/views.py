"""Reading a view's messages (a saved view, or a built-in one) from the mail index
(``docs/requirements/mail-client.md``, *Views*): its folders' rows merged newest first (or
oldest), on the index's cursor, which names the view (another view refuses it). In a saved view
and *All inboxes* a folder that is not on the index, or not ready, is left out and named in the
first page's ``not_indexed``; nothing is read live, not even the mail an age limit leaves out. A
view by folder role (*All sent*...) reads those folders live instead, merged by arrival with the
index's rows (``read._mixed_page``), and names only what it cannot read at all: on Gmail, *All
archive* (All Mail without INBOX, Sent and Drafts) while All Mail is off the index, and what All
Mail's age limit leaves out of it. The server is asked only what the index cannot say: on Gmail,
which folder is All Mail and which label a folder is; for a search over every folder, the
account's folders; for a view by role, which folder has the role when the index's turn has not
said (on Gmail, Sent and Drafts, which are labels)."""

from __future__ import annotations

from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Final, Literal

from sqlalchemy import select, tuple_

from mailroom.auth.users import time_zone_of
from mailroom.errors import mail_refusal
from mailroom.mail.connections import PasswordMissing
from mailroom.mail.index import reads as index_reads
from mailroom.mail.service._shared import _accounts, _call
from mailroom.mail.service.read import (
    ALL_FOLDERS,
    HOST_CODES,
    _as_archives,
    _mixed_page,
    _password_missing_failure,
    _with_password_failures,
)
from mailroom.models import MailIndexFolder
from mailroom_core import mail as core
from mailroom_core.mail import MailError, Page, PageFailure, SearchQuery, Source

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom.mail.index.reads import IndexSource
    from mailroom_core.mail import Folder, MailConnections

_NOT_A_CURSOR = "Not a cursor; use the one from the previous page."
_OTHER_VIEW = "That cursor is another list's; use the one from this view's previous page."
TEXT_REFUSED: Final = "A view reads the mail index, which cannot search a message's text."

type ViewRole = Literal["sent", "drafts", "archive", "junk", "trash"]
"""The folder roles the built-in views by role read."""


@dataclass(frozen=True, slots=True)
class ViewPage:
    """A page of a view; ``not_indexed``: its folders left out (``*``: an account's every
    folder), ``read_live``: those of a view by role off the index, read live (``building``: of
    them, those switched on, the index still building them), ``age_limited``:
    those whose mail older than the index's age limit is left out, not read live (Gmail's All
    Mail in *All archive*); on the first page only."""

    page: Page
    not_indexed: tuple[Source, ...]
    read_live: tuple[Source, ...] = ()
    age_limited: tuple[Source, ...] = ()
    building: frozenset[Source] = frozenset()


@dataclass(frozen=True, slots=True)
class RoleSources:
    """The folders a view by role reads, and among them the Gmail All Mail folders read as
    *All archive* (without ``index_reads.NOT_ARCHIVED``'s rows); the accounts the server could
    not answer for."""

    sources: list[Source]
    archives: set[Source]
    failures: tuple[PageFailure, ...] = ()


def view_messages(
    ctx: AppContext,
    user_id: int,
    sources: Sequence[Source],
    query: SearchQuery | None,
    *,
    view: str,
    role: ViewRole | None = None,
    limit: int = 25,
    cursor: str | None = None,
    group: bool = False,
    oldest: bool = False,
    subfolders: bool = False,
    via: Via = "web",
) -> ViewPage:
    """The messages of ``sources`` (a folder ``ALL_FOLDERS``: every folder of its account, as a
    search reads them; with ``subfolders``, each folder's subfolders too) matching ``query``,
    newest first, from the index only; with ``role``, those of the folder with that role of each
    of the user's accounts in place of ``sources``, read live where the index does not hold them
    (``role_sources``). Sources of an account that is not the user's are left out. A source the
    server must be asked about and cannot be is a failure of the page; a cursor whose folder
    changed is ``stale_reference``, one read in another view than ``view`` (``view_tag``)
    ``invalid_argument``. ``group``: by conversation (a ``ConversationPage``). ``oldest``: oldest
    first; with ``role``, only when nothing is read live (an ``IndexPage`` says so). A cursor's
    page goes on in the order it was given in."""
    if not index_reads.readable(query):
        raise mail_refusal("invalid_argument", TEXT_REFUSED)
    accounts = _accounts(ctx, user_id)
    mine = [source for source in sources if accounts.has(source.account)]
    mode = index_reads.INDEX if role is None else index_reads.MIXED
    resumed = None
    if cursor is not None:
        try:
            resumed = index_reads.decode_cursor(cursor)
        except MailError as error:
            raise mail_refusal(error.code, error.message) from None
        if resumed is None or resumed.mode != mode:
            raise mail_refusal("invalid_argument", _NOT_A_CURSOR)
        if resumed.view != view:
            raise mail_refusal("invalid_argument", _OTHER_VIEW)
    if role is None:
        used = list(dict.fromkeys(source.account for source in mine))
    else:
        used = list(accounts.ids())

    def read(connections: MailConnections) -> ViewPage:
        if role is not None:
            return _role_page(
                ctx,
                connections,
                user_id,
                used,
                role,
                query,
                resumed,
                limit,
                group=group,
                oldest=oldest,
            )
        first = oldest if resumed is None else resumed.oldest
        with ctx.session_maker() as db:
            if resumed is not None:
                picked = index_reads.resumed_sources(db, user_id, resumed, accounts.ids())
                after = resumed.key
                failures = resumed.failures(HOST_CODES)
                not_indexed: list[Source] = []
            else:
                picked, failures, not_indexed = view_sources(
                    db, connections, user_id, mine, subfolders=subfolders
                )
                after = None
            rows = index_reads.read_page_rows(
                db,
                user_id,
                picked,
                query,
                zone=time_zone_of(db, user_id),
                limit=limit + 1,
                after=after,
                oldest=first,
                group=group,
                listing=connections.folders,
            )
        kept = rows[:limit]
        conversations = [c for _, _, c in kept if c is not None] if group else None
        following = None
        if len(rows) > limit:
            key = rows[limit - 1][1]
            following = index_reads.IndexCursor.index(
                picked, key, failures, HOST_CODES, oldest=first
            ).encode()
        page = index_reads.page_of(
            [summary for summary, _, _ in kept], conversations, following, failures, oldest=first
        )
        return ViewPage(page, tuple(not_indexed))

    if not used and resumed is None:
        empty = index_reads.page_of((), [] if group else None, None, (), oldest=oldest)
        return ViewPage(empty, ())
    viewed = _call(ctx, user_id, accounts, "mail_view_listed", via, "*", read, on=used)
    page = _with_password_failures(ctx, user_id, viewed.page)
    return replace(viewed, page=replace(page, next_cursor=_bound(page.next_cursor, view)))


def _bound(cursor: str | None, view: str) -> str | None:
    """``cursor`` naming the view its page was read in."""
    decoded = index_reads.decode_cursor(cursor)
    return None if decoded is None else replace(decoded, view=view).encode()


def _role_page(
    ctx: AppContext,
    connections: MailConnections,
    user_id: int,
    accounts: Sequence[int],
    role: ViewRole,
    query: SearchQuery | None,
    resumed: index_reads.IndexCursor | None,
    limit: int,
    *,
    group: bool,
    oldest: bool,
) -> ViewPage:
    """A page of the view by ``role`` over ``accounts``: the folders the index holds from it, the
    others (and what an age limit leaves out) read live, merged by arrival (``_mixed_page``), from
    ``resumed`` (a mixed cursor) when given: ``invalid_argument`` when its live tail names a
    folder that is not the role's."""
    live = partial(core.read_page, connections, host_codes=HOST_CODES)
    listing = listing_of(connections)
    age_limited: list[Source] = []
    building: frozenset[Source] = frozenset()
    with ctx.session_maker() as db:
        zone = time_zone_of(db, user_id)
        if resumed is not None:
            picked = index_reads.resumed_sources(db, user_id, resumed, accounts)
            tail = _role_tail(db, connections, user_id, accounts, role, resumed, listing)
            failures = resumed.failures(HOST_CODES)
            key, after, not_indexed, off = resumed.key, resumed.live, [], []
            oldest = resumed.oldest and not tail
        else:
            found = role_sources(db, connections, user_id, accounts, role, listing=listing)
            failures, archives = list(found.failures), found.archives
            picked, failed, left = view_sources(
                db, connections, user_id, found.sources, listing=listing
            )
            failures += failed
            # All Mail read as All archive is never read live (it would be INBOX's too): what
            # its age limit leaves out is named instead.
            age_limited = [
                Source(s.account, s.folder)
                for s in picked
                if _named(s, archives) and index_reads.tail_of([s], query, zone)
            ]
            picked = _as_archives(picked, archives)
            not_indexed = [s for s in left if s in archives]
            off = [s for s in left if s not in archives]
            building = _switched_on(db, user_id, off)
            tail = [
                *((s.account, s.folder, None) for s in off),
                *index_reads.tail_of(picked, query, zone),
            ]
            key, after = None, None
            oldest = oldest and not tail
    page = _mixed_page(
        ctx,
        connections,
        live,
        user_id,
        picked,
        tail,
        query,
        zone,
        limit,
        key=key,
        cursor=after,
        failures=failures,
        group=group,
        oldest=oldest,
    )
    return ViewPage(page, tuple(not_indexed), tuple(off), tuple(age_limited), building)


def _switched_on(db: Session, user_id: int, sources: Sequence[Source]) -> frozenset[Source]:
    """Those of ``sources`` switched on the index, which it has not built yet."""
    if not sources:
        return frozenset()
    rows = db.execute(
        select(MailIndexFolder.account_id, MailIndexFolder.path).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.enabled,
            tuple_(MailIndexFolder.account_id, MailIndexFolder.path).in_(
                [(s.account, s.folder) for s in sources]
            ),
        )
    )
    return frozenset(Source(account, path) for account, path in rows)


def _role_tail(
    db: Session,
    connections: MailConnections,
    user_id: int,
    accounts: Sequence[int],
    role: ViewRole,
    resumed: index_reads.IndexCursor,
    listing: Callable[[int], list[Folder]],
) -> list[index_reads.TailEntry]:
    """The live tail ``resumed`` carries, of ``accounts``; ``invalid_argument`` when it names a
    folder that is not the role's (a cursor forged, or another list's). An account the server
    cannot answer for now is left out of it."""
    tail = [entry for entry in resumed.tail if entry[0] in accounts]
    if not tail:
        return tail
    found = role_sources(
        db, connections, user_id, sorted({entry[0] for entry in tail}), role, listing=listing
    )
    failed = {failure.account for failure in found.failures}
    kept = [entry for entry in tail if entry[0] not in failed]
    if any(Source(account, path) not in found.sources for account, path, _ in kept):
        raise mail_refusal("invalid_argument", _NOT_A_CURSOR)
    return kept


def _named(source: IndexSource, archives: Collection[Source]) -> bool:
    return source.labels is None and Source(source.account, source.folder) in archives


def listing_of(connections: MailConnections) -> Callable[[int], list[Folder]]:
    """``connections.folders`` asked once per account (a LIST), for one page's reads."""
    listed: dict[int, list[Folder]] = {}

    def listing(account: int) -> list[Folder]:
        if account not in listed:
            listed[account] = connections.folders(account)
        return listed[account]

    return listing


def role_sources(
    db: Session,
    connections: MailConnections,
    user_id: int,
    accounts: Sequence[int],
    role: ViewRole,
    *,
    listing: Callable[[int], list[Folder]] | None = None,
) -> RoleSources:
    """The folder with ``role`` of each of ``accounts``, as the index's turn last named it
    (``MailIndexFolder.role``), else as the server lists it: an account whose turn named roles
    (its INBOX's) and no such folder has none. On Gmail Sent and Drafts are labels, which the
    server names, and *All archive* reads All Mail without INBOX, Sent and Drafts: those All Mail
    sources are its ``archives``. An account the server cannot answer for is a failure.
    ``listing``: the server's folders, asked once per account for the page (``listing_of``)."""
    listed = listing or listing_of(connections)
    rows = db.execute(
        select(MailIndexFolder.account_id, MailIndexFolder.path, MailIndexFolder.role).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id.in_(sorted(set(accounts))),
            MailIndexFolder.role.in_([role, "inbox", "all"]),
        )
    )
    named: dict[tuple[int, str | None], str] = {(a, kind): path for a, path, kind in rows}
    sources: list[Source] = []
    failures: list[PageFailure] = []
    archives: set[Source] = set()
    for account in dict.fromkeys(accounts):
        path = named.get((account, role))
        if path is None and (account, "inbox") in named:
            continue  # its roles are known (an INBOX of its own: not Gmail), and none is this
        try:
            if path is None and role == "archive" and connections.capabilities(account).gmail:
                path = named.get((account, "all")) or _listed(listed, account, "all")
                if path is not None:
                    archives.add(Source(account, path))
            elif path is None:
                path = _listed(listed, account, role)
        except MailError as error:
            failures.append(PageFailure.of(account, None, error))
            continue
        except PasswordMissing:
            failures.append(_password_missing_failure(account, None))
            continue
        if path is not None:
            sources.append(Source(account, path))
    return RoleSources(sources, archives, tuple(failures))


def _listed(listing: Callable[[int], list[Folder]], account: int, role: str) -> str | None:
    return next((f.path for f in listing(account) if f.role == role), None)


def role_view_sources(
    ctx: AppContext, user_id: int, role: ViewRole, *, via: Via = "web"
) -> RoleSources:
    """The folders the view by ``role`` reads (``role_sources``), for a search in it and its
    refresh; an account the server cannot answer for is left out."""
    accounts = _accounts(ctx, user_id)
    used = list(accounts.ids())
    if not used:
        return RoleSources([], set())

    def read(connections: MailConnections) -> RoleSources:
        with ctx.session_maker() as db:
            return role_sources(db, connections, user_id, used, role)

    return _call(ctx, user_id, accounts, "mail_view_sources", via, "*", read, on=used)


def view_sources(
    db: Session,
    connections: MailConnections,
    user_id: int,
    sources: Sequence[Source],
    *,
    subfolders: bool = False,
    listing: Callable[[int], list[Folder]] | None = None,
) -> tuple[list[IndexSource], list[PageFailure], list[Source]]:
    """``sources`` as the index reads them (with ``subfolders``, each one's subfolders too, as
    the server lists them), one by one, merged per indexed folder; with the failures of those
    the server could not answer for, and the sources left out. ``listing`` as
    ``role_sources``'."""
    ready = index_reads.ready_rows(db, user_id, [source.account for source in sources])
    indexed = {account for account, _ in ready}
    listing = listing or listing_of(connections)

    def gmail(account: int) -> bool:
        return connections.capabilities(account).gmail

    failures: list[PageFailure] = []
    not_indexed: list[Source] = []
    found: list[IndexSource] = []
    for source in dict.fromkeys(sources):
        try:
            if source.folder == ALL_FOLDERS and source.account not in indexed:
                not_indexed.append(source)
                continue
            wanted = [source]
            if subfolders and source.folder != ALL_FOLDERS:
                paths = core.read_folders(
                    connections, source.account, source.folder, subfolders=True
                )
                wanted = [Source(source.account, path) for path in paths]
            elif source.folder == ALL_FOLDERS:
                paths = core.searchable_folders(connections, source.account)
                wanted = index_reads.every_folder_sources(
                    db,
                    user_id,
                    [Source(source.account, path) for path in paths],
                    indexed,
                    gmail=gmail,
                    listing=listing,
                )
            for one in wanted:
                picked = index_reads.index_sources(
                    db, user_id, [one], gmail=gmail, listing=listing, rows=ready
                )
                if picked is None:
                    not_indexed.append(one)
                else:
                    found.extend(picked)
        except MailError as error:
            failures.append(PageFailure.of(source.account, source.folder, error))
        except PasswordMissing:
            failures.append(_password_missing_failure(source.account, source.folder))
    return _merged(found), failures, not_indexed


def _merged(found: Sequence[IndexSource]) -> list[IndexSource]:
    """One source per indexed folder: on Gmail, the labels of each folder read from All Mail
    together, so that a message carrying two of them comes once, listed under the first the
    view names that it carries (``IndexSource.listed``); with All Mail itself, every row, listed
    under none."""
    out: dict[int, IndexSource] = {}
    for source in found:
        held = out.get(source.folder_id)
        if held is None:
            out[source.folder_id] = source
            continue
        live = tuple(dict.fromkeys((*held.live, *source.live)))
        if held.labels is None or source.labels is None:
            # All Mail read whole: its live tail is All Mail's alone, not a label's again.
            whole = held if held.labels is None else source
            out[source.folder_id] = replace(held, labels=None, live=whole.live, listed=())
            continue
        labels = tuple(sorted({*held.labels, *source.labels}))
        listed = dict(held.listed)
        for label, path in source.listed:
            listed.setdefault(label, path)
        out[source.folder_id] = replace(
            held, labels=labels, live=live, listed=tuple(listed.items())
        )
    return list(out.values())
