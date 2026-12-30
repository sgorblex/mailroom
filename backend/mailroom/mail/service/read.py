"""Reading a user's mail: folders, pages of messages (a list, a search), one message, its thread,
its HTML, its attachments, its source and its printable form, an account's quota and whether its
server keeps keywords."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import suppress
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import partial
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, Literal, cast

from sqlalchemy.exc import SQLAlchemyError

from mailroom.accounts.service import require_subkey
from mailroom.errors import Refusal, mail_refusal
from mailroom.mail import remote_senders
from mailroom.mail import tags as user_tags
from mailroom.mail.arrival_images import shown_unasked
from mailroom.mail.connections import PASSWORD_MISSING, PASSWORD_MISSING_TEXT, PasswordMissing
from mailroom.mail.image_proxy import proxied_images
from mailroom.mail.index import reads as index_reads
from mailroom.mail.index.addresses import written_to
from mailroom.mail.index.reads import Conversation
from mailroom.mail.search_syntax import EVERY, condition_json, named_accounts
from mailroom.mail.service._shared import (
    _accounts,
    _call,
    _index_read_failed,
    _message_ref,
    _missing_password,
    _run,
    _usable,
    unknown_account,
)
from mailroom_core import mail as core
from mailroom_core.mail import MESSAGES, MailError, Page, PageFailure, SearchQuery, Source

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Mapping, Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom.mail.service._shared import _Accounts
    from mailroom_core.config import AccountConfig, TimeZoneName
    from mailroom_core.mail import (
        Attachment,
        Criteria,
        Folder,
        MailboxContext,
        MailConnections,
        MailErrorCode,
        MessageRef,
        MessageSummary,
        MessageView,
        Quota,
        RawMessage,
    )
    from mailroom_core.render import Marker, SafeHtml

logger = logging.getLogger(__name__)

type AllAccounts = Literal["*"]
ALL_ACCOUNTS: Final[AllAccounts] = "*"
ALL_FOLDERS: Final = core.ALL_FOLDERS
INLINE_IMAGE_BYTES: Final = 5 * 1024 * 1024
"""The ``cid:`` images inlined into one HTML view, in total; past it an image keeps only its
alt text."""
SOURCES_SECONDS: Final = 12.0
"""How long an all-accounts search waits for an account's folders and, when the query needs them
(``has_attachment``, ``gmail_query``), its capabilities before it is a ``timeout`` failure (a
blackholed server costs two 10 s connects). The capabilities can log in, so such a query logs in
within this bound even when it reads one folder; mailroom-core's ``search_messages`` does the
same."""
KEYWORDS_SECONDS: Final = 5.0
"""How long the accounts listing waits for its accounts' keyword answers (``account_keywords``):
an account still asked then is listed as not known, so one slow server holds no listing up."""
ACCOUNT_SECONDS: Final = 25.0
"""When an all-accounts search cuts the accounts still reading their mailbox (``timeout``
failures), inside the pool's 30 s deadline, so the others still answer."""
HOST_CODES: Final = MappingProxyType({PASSWORD_MISSING: PASSWORD_MISSING_TEXT})
_ANOTHER_LISTS: Final = "That cursor is another list's; use the one from this list's previous page."
_ANOTHER_SEARCH: Final = (
    "That cursor is another search's; use the one from this search's previous page."
)
"""The app's own codes an account of an all-accounts search fails with that its cursor carries,
each with its fixed message."""


def folders(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    *,
    counts: bool = True,
    every: bool = False,
    tags: bool = False,
    via: Via = "web",
) -> list[Folder]:
    """The account's selectable folders in mailroom-core's order (special-use first, then the rest
    by path), with their counts unless ``counts`` is off: a folder the index holds whole
    (ready, no age limit) has the index's counts, UIDVALIDITY and UIDNEXT
    (``counted_folders``); on Gmail, with All Mail held so, INBOX and each label's folder have
    the counts of All Mail's rows carrying its label (``label_counts``), without UIDVALIDITY or
    UIDNEXT (a mark read reads them then), or STATUS's when those cannot be read; each other one
    STATUS's (one command per folder). ``every``: the ``\\Noselect`` ones too (a tree's parents,
    without counts). On Gmail the folders of the labels the user's tags are kept as are left out,
    unless ``tags``."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)
    held = _index_counts(ctx, user_id, account_id) if counts else {}

    def read(connections: MailConnections) -> list[Folder]:
        if not tags and connections.capabilities(account_id).gmail:
            hidden = _tag_labels(ctx, user_id)
            return [f for f in listed_counted(connections) if f.path.casefold() not in hidden]
        return listed_counted(connections)

    def listed_counted(connections: MailConnections) -> list[Folder]:
        if not held:
            return connections.folders(account_id, with_status=counts)
        gmail = connections.capabilities(account_id).gmail

        def live(folder: Folder) -> bool:
            return folder.path not in held and not (
                gmail and index_reads.gmail_label(folder) is not None
            )

        listed = connections.folders(account_id, with_status=live)
        labels = _label_counts(ctx, user_id, account_id, listed, held) if gmail else None
        if gmail and labels is None:
            listed = connections.folders(account_id, with_status=lambda f: f.path not in held)
        return [_counted(folder, held.get(folder.path), labels) for folder in listed]

    listed = _call(ctx, user_id, accounts, "mail_folders", via, account_id, read)
    return listed if every else [folder for folder in listed if folder.selectable]


def _tag_labels(ctx: AppContext, user_id: int) -> set[str]:
    """The labels the user's tags are kept as on Gmail, folded; none when they cannot be read."""
    return user_tags.gmail_labels(user_tags.read_tags(ctx, user_id) or ())


def _counted(
    folder: Folder, held: Folder | None, labels: Mapping[str, tuple[int, int]] | None
) -> Folder:
    """``folder`` with the index's counts ``held``, if any; on Gmail (``labels``: All Mail's
    counts per label, None when they could not be read), a label's folder with its label's."""
    if not folder.selectable:
        return folder
    if held is None:
        label = None if labels is None else index_reads.gmail_label(folder)
        if labels is None or label is None:
            return folder
        messages, unseen = labels.get(label, (0, 0))
        return replace(folder, messages=messages, unseen=unseen)
    return replace(
        folder,
        messages=held.messages,
        unseen=held.unseen,
        uid_validity=held.uid_validity,
        uid_next=held.uid_next,
        highest_modseq=held.highest_modseq,
    )


def indexable_folders(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    *,
    via: Via = "web",
    counted: Callable[[Folder], bool] | None = None,
) -> tuple[bool, list[Folder]]:
    """Whether the account's server is Gmail (``X-GM-EXT-1``), and its selectable folders with
    their counts (with ``counted``, those of the folders it holds true of only): what the mail
    index's folders follow."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)

    def read(connections: MailConnections) -> tuple[bool, list[Folder]]:
        gmail = connections.capabilities(account_id).gmail
        listed = connections.folders(account_id, with_status=counted or True)
        return gmail, [folder for folder in listed if folder.selectable]

    return _call(ctx, user_id, accounts, "mail_index_folders", via, account_id, read)


def folder_segments(folder: Folder) -> list[str]:
    """``folder``'s path split on its delimiter: how a rule set names a folder."""
    return folder.path.split(folder.delimiter) if folder.delimiter else [folder.path]


def list_messages(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    folder: str = "INBOX",
    *,
    limit: int = 25,
    cursor: str | None = None,
    subfolders: bool = False,
    group: bool = False,
    oldest: bool = False,
    via: Via = "web",
) -> Page:
    """One folder, newest first; with ``oldest``, oldest first where the index holds all it
    reads (``_from_index``; an ``IndexPage`` says so). A folder that cannot be read is refused
    with its error, not reported in the page. With ``subfolders``, the folder and its subfolders
    merged (mailroom-core's ``read_folders``): each one that cannot be read is a failure of the
    page. Read from the index when every folder is indexed and ready (``_from_index``), else live.
    ``group``: by conversation, when read from the index (a ``ConversationPage``)."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)

    def read(connections: MailConnections) -> Page:
        def sources() -> list[Source]:
            paths = core.read_folders(connections, account_id, folder, subfolders=subfolders)
            return [Source(account_id, path) for path in paths]

        indexed = _from_index(
            ctx,
            connections,
            user_id,
            [account_id],
            sources,
            None,
            limit=limit,
            cursor=cursor,
            group=group,
            oldest=oldest,
        )
        if indexed is not None:
            return indexed
        return core.list_messages(
            connections, account_id, folder, limit=limit, cursor=cursor, subfolders=subfolders
        )

    page = _call(ctx, user_id, accounts, "mail_listed", via, account_id, read)
    page = _with_password_failures(ctx, user_id, page)
    if not subfolders:
        _first_failure(page)
    return page


def search(
    ctx: AppContext,
    user_id: int,
    account: int | AllAccounts,
    folder: str,
    query: SearchQuery,
    *,
    limit: int = 25,
    cursor: str | None = None,
    subfolders: bool = False,
    group: bool = False,
    oldest: bool = False,
    via: Via = "web",
) -> Page:
    """``query`` over one account or all (``ALL_ACCOUNTS``), in one folder (with
    ``subfolders``, its subfolders too; refused with ``ALL_FOLDERS``) or all
    (``ALL_FOLDERS``: not Junk or Trash; only the ``\\All`` folder where there is one). Over all
    accounts, one that cannot be searched is a failure of the page with no folder (an account
    without a usable password: code ``password_missing``; one too slow: ``timeout``) and the
    others still answer, however many there are; later pages report it again without asking it
    again (nor checking its password), until paging ends. Over one account and one folder, its
    error is refused, as for a list, unless it reads subfolders too. Without ``text`` and
    ``gmail_query``, read from the index when every folder is indexed and ready
    (``_from_index``), else live; ``group`` and ``oldest`` as for a list. Its cursors
    are bound to ``query`` (``_bound``)."""
    check_search(folder, query, subfolders=subfolders)
    cursor = _unbound(cursor, query)
    accounts = _accounts(ctx, user_id)
    if account == ALL_ACCOUNTS:
        page = _search_several(
            ctx,
            user_id,
            accounts,
            accounts.ids(),
            lambda connections, each: _sources(connections, each, folder, query, subfolders),
            query,
            limit=limit,
            cursor=cursor,
            every_folder=folder == ALL_FOLDERS,
            group=group,
            oldest=oldest,
            via=via,
        )
        return _bound(page, query)
    _usable(ctx, user_id, accounts, account)
    one = account

    def read(connections: MailConnections) -> Page:
        def sources() -> list[Source]:
            paths = core.search_paths(connections, one, folder, subfolders=subfolders)
            return [Source(one, path) for path in paths]

        indexed = _from_index(
            ctx,
            connections,
            user_id,
            [one],
            sources,
            query,
            limit=limit,
            cursor=cursor,
            every_folder=folder == ALL_FOLDERS,
            group=group,
            oldest=oldest,
        )
        if indexed is not None:
            return indexed
        return core.search_messages(
            connections, [one], folder, query, limit=limit, cursor=cursor, subfolders=subfolders
        )

    page = _call(ctx, user_id, accounts, "mail_searched", via, account, read)
    page = _with_password_failures(ctx, user_id, page)
    if folder != ALL_FOLDERS and not subfolders:
        _first_failure(page)
    return _bound(page, query)


def search_folders(
    ctx: AppContext,
    user_id: int,
    sources: Sequence[Source],
    query: SearchQuery,
    *,
    limit: int = 25,
    cursor: str | None = None,
    group: bool = False,
    oldest: bool = False,
    archives: Collection[Source] = (),
    subfolders: bool = False,
    bound: bool = False,
    via: Via = "web",
) -> Page:
    """``query`` over ``sources``, some folders of any of the user's accounts (a folder
    ``ALL_FOLDERS``: every folder of its account; with ``subfolders``, each other one's
    subfolders too), as ``search`` reads several accounts. Sources
    of an account that is not the user's are left out; a folder that cannot be read is a failure
    of the page. ``archives``: Gmail All Mail folders among them read as *All archive*, from the
    index only, without ``index_reads.NOT_ARCHIVED``'s rows; one off the index is left out, as
    the view leaves it out (read live, All Mail would be INBOX's too). Cursors as ``search``'s,
    with ``bound`` bound to ``sources`` and ``subfolders`` as well (``scope_tag``)."""
    check_search("INBOX", query, subfolders=False)
    scope = scope_tag(sources, subfolders=subfolders) if bound else None
    cursor = _unbound(cursor, query, scope)
    accounts = _accounts(ctx, user_id)
    if archives:
        with ctx.session_maker() as db:
            held = index_reads.ready_rows(db, user_id, sorted({s.account for s in archives}))
        sources = [s for s in sources if s not in archives or (s.account, s.folder) in held]
    folders: dict[int, list[str]] = {}
    for source in dict.fromkeys(sources):
        if accounts.has(source.account):
            folders.setdefault(source.account, []).append(source.folder)

    def find(connections: MailConnections, account: int) -> tuple[list[Source], _Criteria]:
        found: list[Source] = []
        for folder in folders[account]:
            deep = subfolders and folder != ALL_FOLDERS
            try:
                paths = core.search_paths(connections, account, folder, subfolders=deep)
            except MailError as error:
                if not deep or error.code != "mailbox_missing":
                    raise
                # The read says it is missing, for it alone: the account's others are read.
                paths = [folder]
            found.extend(Source(account, path) for path in paths)
        return list(dict.fromkeys(found)), _criteria(connections, account, query)

    page = _search_several(
        ctx,
        user_id,
        accounts,
        list(folders),
        find,
        query,
        limit=limit,
        cursor=cursor,
        group=group,
        oldest=oldest,
        via=via,
        mixed=True,
        archives=archives,
    )
    return _bound(page, query, scope)


def own_sources(ctx: AppContext, user_id: int, sources: Sequence[Source]) -> list[Source]:
    """``sources`` each once, INBOX in capitals, as a saved view keeps them, an account's own
    folders dropped beside its ``ALL_FOLDERS``, which reads them already (nothing counted or acted
    on twice); ``not_found`` for an account that is not the user's. A folder is not looked up:
    one that is missing is a failure of the page, as in a view."""
    accounts = _accounts(ctx, user_id)
    for source in sources:
        if not accounts.has(source.account):
            raise unknown_account()
    every = {s.account for s in sources if s.folder == ALL_FOLDERS}
    return list(
        dict.fromkeys(
            Source(s.account, "INBOX" if s.folder.upper() == "INBOX" else s.folder)
            for s in sources
            if s.folder == ALL_FOLDERS or s.account not in every
        )
    )


def scope_tag(sources: Sequence[Source], *, subfolders: bool) -> str:
    """The canonical form of a search's ``sources``, which its cursors are bound to as well."""
    named = sorted({(s.account, s.folder) for s in sources})
    return json.dumps([named, subfolders], separators=(",", ":"), ensure_ascii=False)


def _query_tag(query: SearchQuery, scope: str | None = None) -> str:
    """A digest of ``query``'s canonical form (its fields, ``where`` as ``condition_json``), and
    of ``scope``'s (``scope_tag``) when given."""
    fields = [
        query.sender,
        query.to,
        query.subject,
        query.text,
        None if query.since is None else query.since.isoformat(),
        None if query.before is None else query.before.isoformat(),
        query.unread,
        query.flagged,
        query.handled,
        query.has_attachment is True,
        query.gmail_query,
        None if query.where is None else condition_json(query.where),
    ]
    if scope is not None:
        fields.append(scope)
    text = json.dumps(fields, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    digest = hashlib.sha256(text).digest()[:9]
    return base64.urlsafe_b64encode(digest).decode("ascii")


def bound_cursor(cursor: str, query: SearchQuery, scope: str | None = None) -> str:
    """``cursor`` bound to ``query`` (and ``scope``): the digest ``_query_tag``, a dot, then the
    cursor itself, so that ``_unbound`` refuses it for another query."""
    return f"{_query_tag(query, scope)}.{cursor}"


def _bound(page: Page, query: SearchQuery, scope: str | None = None) -> Page:
    """``page`` with its cursor bound to ``query`` (``bound_cursor``)."""
    if page.next_cursor is None:
        return page
    return replace(page, next_cursor=bound_cursor(page.next_cursor, query, scope))


def _unbound(cursor: str | None, query: SearchQuery, scope: str | None = None) -> str | None:
    """The cursor a page of ``query`` (and ``scope``) gave (``_bound``), without its digest;
    ``invalid_argument`` for one another query or scope, or a list, gave."""
    if cursor is None:
        return None
    tag, dot, inner = cursor.partition(".")
    if not dot or tag != _query_tag(query, scope):
        raise mail_refusal("invalid_argument", _ANOTHER_SEARCH)
    return inner


def _search_several(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    wanted: Sequence[int],
    find: _Find,
    query: SearchQuery,
    *,
    limit: int,
    cursor: str | None,
    every_folder: bool = False,
    group: bool,
    oldest: bool,
    via: Via,
    mixed: bool = False,
    archives: Collection[Source] = (),
) -> Page:
    """``query`` over the folders ``find`` gives for each ``wanted`` account, whose failures are
    the page's (``search``); ``mixed`` and ``archives`` as ``_from_index``'s."""
    try:
        resumed = index_reads.decode_cursor(cursor)
        if resumed is not None:
            carried = resumed.failures(HOST_CODES)
        else:
            carried = [] if cursor is None else core.cursor_failures(cursor, HOST_CODES)
    except MailError as error:
        raise mail_refusal(error.code, error.message) from None
    failed_before = {f.account for f in carried if f.folder is None}
    if wanted:
        require_subkey(ctx.subkey)
    skipped: list[PageFailure] = []
    usable = []
    for account_id in wanted:
        if account_id in failed_before:
            continue
        if _missing_password(ctx, user_id, account_id):
            skipped.append(_password_missing_failure(account_id, None))
        else:
            usable.append(account_id)
    if not usable:
        before = [f for f in carried if f.folder is None]
        if cursor is not None:
            oldest = resumed is not None and resumed.oldest
        return index_reads.page_of(
            (), [] if group else None, None, [*before, *skipped], oldest=oldest
        )
    page = _call(
        ctx,
        user_id,
        accounts,
        "mail_searched",
        via,
        ALL_ACCOUNTS,
        lambda connections: _search_accounts(
            connections,
            usable,
            partial(find, connections),
            limit=limit,
            cursor=cursor,
            skipped=skipped,
            index=partial(
                _from_index,
                ctx,
                connections,
                user_id,
                usable,
                query=query,
                limit=limit,
                every_folder=every_folder,
                group=group,
                oldest=oldest,
                mixed=mixed,
                archives=archives,
            ),
        ),
        on=usable,
    )
    return _with_password_failures(ctx, user_id, page)


def check_search(folder: str, query: SearchQuery, *, subfolders: bool) -> None:
    """Refuses, before anything connects, a term with a line break and ``subfolders`` with
    ``ALL_FOLDERS``. The criteria are written as for Gmail: a negated attachment is refused only
    where it is read live off Gmail."""
    try:
        core.search_arguments(query.criteria(gmail=True))
        core.check_subfolders(folder, subfolders=subfolders)
    except MailError as error:
        raise mail_refusal(error.code, error.message) from None


def _password_missing_failure(account_id: int, folder: str | None) -> PageFailure:
    code = cast("MailErrorCode", PASSWORD_MISSING)  # the app's own code
    return PageFailure(account_id, folder, code, PASSWORD_MISSING_TEXT)


def _with_password_failures(ctx: AppContext, user_id: int, page: Page) -> Page:
    """``page`` with each ``server_error`` of an account whose password no longer opens as
    ``password_missing``: mailroom-core reports any failure to open a connection, the pool's
    ``PasswordMissing`` included, as a server error of the source."""
    if not page.failures:
        return page
    return replace(page, failures=password_checked(ctx, user_id, page.failures))


def password_checked(
    ctx: AppContext, user_id: int, failures: Sequence[PageFailure]
) -> tuple[PageFailure, ...]:
    """``failures`` with each ``server_error`` of an account whose password no longer opens as
    ``password_missing`` (``_with_password_failures``)."""
    missing: dict[int, bool] = {}

    def checked(failure: PageFailure) -> PageFailure:
        if failure.code != "server_error":
            return failure
        if failure.account not in missing:
            missing[failure.account] = _missing_password(ctx, user_id, failure.account)
        if missing[failure.account]:
            return _password_missing_failure(failure.account, failure.folder)
        return failure

    return tuple(checked(f) for f in failures)


def _first_failure(page: Page) -> None:
    """Refuse with the page's first failure, if any: a single source answers its error."""
    if page.failures:
        failure = page.failures[0]
        raise mail_refusal(failure.code, failure.message)


def _sources(
    connections: MailConnections, account: int, folder: str, query: SearchQuery, subfolders: bool
) -> tuple[list[Source], _Criteria]:
    """What mailroom-core's ``search_messages`` reads in ``account`` (its ``search_paths``), and
    with which criteria (``_criteria``)."""
    paths = core.search_paths(connections, account, folder, subfolders=subfolders)
    return [Source(account, path) for path in paths], _criteria(connections, account, query)


type _Criteria = Criteria | MailError
"""An account's criteria for a live search, or why its server cannot be searched with them."""


def _criteria(connections: MailConnections, account: int, query: SearchQuery) -> _Criteria:
    """``query``'s criteria for a live search of ``account`` (mailroom-core's
    ``search_criteria``), or its refusal, raised only if the search is read live: the index
    answers what the server cannot (a negated attachment off Gmail)."""
    try:
        return core.search_criteria(connections, account, query)
    except MailError as error:
        return error


type _Find = Callable[[MailConnections, int], tuple[list[Source], _Criteria]]
"""The folders a search reads in an account, and with which criteria (``_criteria``)."""


class _Reading:
    """``connections`` for ``read_page``, counting the mailboxes each account has open for it:
    the accounts that still read when the search's time is up, and only those, are cut, and
    what fails them then is a ``timeout``."""

    def __init__(self, connections: MailConnections) -> None:
        self._connections = connections
        self._lock = threading.Lock()
        self._open: Counter[int] = Counter()
        self._cut: set[int] = set()

    def with_mailbox[T](
        self,
        account_id: int,
        path: str,
        read_only: bool,
        fn: Callable[[MailboxContext], T],
        *,
        reselect: bool = False,
    ) -> T:
        with self._lock:
            self._open[account_id] += 1
        try:
            return self._connections.with_mailbox(
                account_id, path, read_only, fn, reselect=reselect
            )
        except MailError as error:
            with self._lock:
                cut = account_id in self._cut
            if cut and error.code == "unreachable":
                raise MailError("timeout") from None
            raise
        finally:
            with self._lock:
                self._open[account_id] -= 1

    def __getattr__(self, name: str) -> object:
        return getattr(self._connections, name)

    def cut_reading(self) -> None:
        """Cut the accounts still reading a mailbox."""
        with self._lock:
            reading = sorted(account for account, count in self._open.items() if count > 0)
            self._cut.update(reading)
        for account in reading:
            self._connections.interrupt(account)


def _search_accounts(
    connections: MailConnections,
    accounts: Sequence[int],
    find: Callable[[int], tuple[list[Source], _Criteria]],
    *,
    limit: int,
    cursor: str | None,
    skipped: Sequence[PageFailure] = (),
    index: Callable[..., Page | None] | None = None,
) -> Page:
    """mailroom-core's ``search_messages`` over several accounts, with a deadline per account:
    their folders are found (``find``, with the criteria) side by side, ``SOURCES_SECONDS`` at
    most, and the accounts still reading a mailbox at ``ACCOUNT_SECONDS`` are cut (one already
    done is left alone, so another call on it goes on). Each such
    account is a ``timeout`` failure; an account that fails is a
    failure too, whatever the number of accounts. An account that failed before its folders were
    found, on an earlier page, is not asked again: the cursor carries it, and each page reports
    it. ``skipped`` are the accounts the caller did not pass, failed with the app's own codes
    (``HOST_CODES``): the cursor carries them likewise. ``index``: ``_from_index`` for these
    accounts and query, given the sources, the cursor, the failures and the live read: a page
    from the index when it can answer for every folder found; a cursor of the index's goes on
    there, without finding the folders again. An account whose criteria were refused
    (``_criteria``) fails only when the search is read live."""
    started = time.monotonic()

    def read_live(
        sources: Sequence[Source],
        criteria: Mapping[Source, Criteria] | Mapping[int, Criteria],
        *,
        limit: int,
        cursor: str | None,
        account_failures: Sequence[PageFailure],
    ) -> Page:
        return _cut_read(
            connections,
            started,
            sources,
            criteria,
            limit=limit,
            cursor=cursor,
            account_failures=account_failures,
        )

    if index is not None and index_reads.decode_cursor(cursor) is not None:
        indexed = index(list, cursor=cursor, failures=skipped, read_live=read_live)
        if indexed is not None:
            return indexed
    failures = list(skipped)
    sources: list[Source] = []
    criteria: dict[int, Criteria] = {}
    refused: dict[int, MailError] = {}
    failed_before = core.failed_accounts(cursor, HOST_CODES)
    asked = [account for account in accounts if account not in failed_before]
    finder = ThreadPoolExecutor(
        max_workers=max(1, min(len(asked), 8)), thread_name_prefix="mail-src"
    )
    found = {account: finder.submit(find, account) for account in asked}
    wait(found.values(), timeout=SOURCES_SECONDS)
    finder.shutdown(wait=False, cancel_futures=True)
    for account, future in found.items():
        if not future.done():
            connections.interrupt(account)
            failures.append(PageFailure(account, None, "timeout", MESSAGES["timeout"]))
            continue
        try:
            read, own = future.result()
            sources.extend(read)
            if isinstance(own, MailError):
                refused[account] = own
            else:
                criteria[account] = own
        except MailError as error:
            failures.append(PageFailure.of(account, None, error))
        except Exception:
            logger.exception(
                "mail_search_sources_failed",
                extra={"event": "mail_search_sources_failed", "account_id": account},
            )
            failures.append(PageFailure(account, None, "server_error", MESSAGES["server_error"]))
    if index is not None and cursor is None:
        indexed = index(lambda: sources, cursor=None, failures=failures, read_live=read_live)
        if indexed is not None:
            return indexed
    failures += [PageFailure.of(account, None, error) for account, error in refused.items()]
    sources = [source for source in sources if source.account not in refused]
    return read_live(sources, criteria, limit=limit, cursor=cursor, account_failures=failures)


def _cut_read(
    connections: MailConnections,
    started: float,
    sources: Sequence[Source],
    criteria: Mapping[Source, Criteria] | Mapping[int, Criteria],
    *,
    limit: int,
    cursor: str | None,
    account_failures: Sequence[PageFailure],
) -> Page:
    """mailroom-core's ``read_page``, cutting the accounts still reading a mailbox
    ``ACCOUNT_SECONDS`` after ``started`` (``_Reading``)."""
    reading = _Reading(connections)
    timer = threading.Timer(
        max(0.0, started + ACCOUNT_SECONDS - time.monotonic()), reading.cut_reading
    )
    timer.daemon = True
    timer.start()
    try:
        return core.read_page(
            cast("MailConnections", reading),
            sources,
            criteria,
            limit=limit,
            cursor=cursor,
            account_failures=account_failures,
            host_codes=HOST_CODES,
        )
    finally:
        timer.cancel()


type _LiveRead = Callable[..., Page]
"""``read_page`` on the call's connections with ``HOST_CODES``: sources and criteria, then
``limit``, ``cursor`` and ``account_failures`` by keyword."""


def _from_index(
    ctx: AppContext,
    connections: MailConnections,
    user_id: int,
    accounts: Sequence[int],
    sources: Callable[[], list[Source]],
    query: SearchQuery | None,
    *,
    limit: int,
    cursor: str | None,
    failures: Sequence[PageFailure] = (),
    read_live: _LiveRead | None = None,
    every_folder: bool = False,
    group: bool = False,
    oldest: bool = False,
    mixed: bool = False,
    archives: Collection[Source] = (),
) -> Page | None:
    """A list (``query`` None) or a search of the ``sources`` of ``accounts`` read from the mail
    index (``mailroom.mail.index.reads``); None to read it live: the query needs a body's text or
    Gmail's syntax, ``cursor`` is a live one, or a source is not indexed and ready. A cursor of
    the index's goes on in the index, or in the live read of what its age limit leaves out
    (``_tail_page``); one whose folder is no longer readable, or changed, is
    ``stale_reference``. ``failures``: accounts failed before a folder was chosen, carried on as
    a live search carries them. ``every_folder``: the sources are a read of all folders
    (``index_reads.index_sources``). ``group``: a page of conversations
    (``index_reads.ConversationPage``), what is read live each message alone. ``oldest``: oldest
    first, when nothing is left to read live; else newest first, as a cursor's page goes on in
    the order it was given in. ``mixed``: with
    some sources off the index, the others are still read from it, and only those live, merged
    by date (``_mixed_page``). ``archives``: Gmail All Mail sources read as *All archive*
    (``views._archived``), never live. A cursor a view's list gave (naming it) is
    ``invalid_argument`` here."""
    if not index_reads.readable(query):
        return None
    resumed = index_reads.decode_cursor(cursor)
    if cursor is not None and resumed is None:
        return None
    if resumed is not None and resumed.view is not None:
        raise MailError("invalid_argument", _ANOTHER_LISTS)
    live: _LiveRead = read_live or partial(core.read_page, connections, host_codes=HOST_CODES)
    if resumed is not None and resumed.mode == index_reads.TAIL:
        tail = [entry for entry in resumed.tail if entry[0] in accounts]
        before = [] if resumed.live is not None else resumed.failures(HOST_CODES)
        with ctx.session_maker() as db:
            zone = ctx.time_zone_in(db, user_id)
        return _tail_page(
            connections,
            live,
            tail,
            query,
            zone,
            (),
            limit,
            cursor=resumed.live,
            failures=[*before, *failures],
            conversations=() if group else None,
        )
    if resumed is not None and resumed.mode == index_reads.MIXED:
        with ctx.session_maker() as db:
            held = index_reads.resumed_sources(db, user_id, resumed, accounts)
            held_zone = ctx.time_zone_in(db, user_id)
        live_tail = [entry for entry in resumed.tail if entry[0] in accounts]
        return _mixed_page(
            ctx,
            connections,
            live,
            user_id,
            held,
            live_tail,
            query,
            held_zone,
            limit,
            key=resumed.key,
            cursor=resumed.live,
            failures=[*resumed.failures(HOST_CODES), *failures],
            group=group,
        )
    if resumed is None:
        if not _indexed(ctx, user_id, accounts):
            return None
        wanted = sources()
        gmail = lambda account: connections.capabilities(account).gmail  # noqa: E731
        with ctx.session_maker() as db:
            picked = index_reads.index_sources(
                db,
                user_id,
                wanted,
                gmail=gmail,
                listing=connections.folders,
                every_folder=every_folder,
            )
            split = None
            if picked is None and mixed:
                split = _split_indexed(db, user_id, wanted, gmail, connections.folders)
                off_zone = ctx.time_zone_in(db, user_id)
        if picked is not None:
            picked = _as_archives(picked, archives)
        if split is not None:
            indexed, off = _as_archives(split[0], archives), split[1]
            off = [s for s in off if s not in archives]
            off_tail: list[index_reads.TailEntry] = [
                *((s.account, s.folder, None) for s in off),
                *index_reads.tail_of(indexed, query, off_zone),
            ]
            return _mixed_page(
                ctx,
                connections,
                live,
                user_id,
                indexed,
                off_tail,
                query,
                off_zone,
                limit,
                key=None,
                cursor=None,
                failures=failures,
                group=group,
            )
        with ctx.session_maker() as db:
            if picked is None:
                return None
            zone = ctx.time_zone_in(db, user_id)
            oldest = oldest and not index_reads.tail_of(picked, query, zone)
            rows = index_reads.read_page_rows(
                db,
                user_id,
                picked,
                query,
                zone=zone,
                limit=limit + 1,
                oldest=oldest,
                group=group,
                listing=connections.folders,
            )
        carried = list(failures)
    else:
        with ctx.session_maker() as db:
            picked = index_reads.resumed_sources(db, user_id, resumed, accounts)
            zone = ctx.time_zone_in(db, user_id)
            oldest = resumed.oldest
            rows = index_reads.read_page_rows(
                db,
                user_id,
                picked,
                query,
                zone=zone,
                limit=limit + 1,
                after=resumed.key,
                oldest=oldest,
                group=group,
                listing=connections.folders,
            )
        carried = [*resumed.failures(HOST_CODES), *failures]
    messages = tuple(summary for summary, _, _ in rows[:limit])
    conversations = _conversations(rows[:limit]) if group else None
    if len(rows) > limit:
        following = index_reads.IndexCursor.index(
            picked, rows[limit - 1][1], carried, HOST_CODES, oldest=oldest
        )
        return index_reads.page_of(
            messages, conversations, following.encode(), carried, oldest=oldest
        )
    # Read oldest first, the index held everything when the read began.
    tail = [] if oldest else index_reads.tail_of(picked, query, zone)
    if not tail:
        return index_reads.page_of(messages, conversations, None, carried, oldest=oldest)
    remaining = limit - len(messages)
    return _tail_page(
        connections,
        live,
        tail,
        query,
        zone,
        messages,
        remaining,
        cursor=None,
        failures=carried,
        conversations=conversations,
    )


def _conversations(rows: Sequence[index_reads.Row]) -> tuple[Conversation, ...]:
    return tuple(conversation for _, _, conversation in rows if conversation is not None)


def _indexed(ctx: AppContext, user_id: int, accounts: Sequence[int]) -> bool:
    """Whether the index holds a readable folder of ``accounts``; False when it cannot be read
    (``_index_read_failed``), so that a read goes live."""
    try:
        with ctx.session_maker() as db:
            return bool(index_reads.ready_rows(db, user_id, accounts))
    except Exception as exc:
        _index_read_failed(user_id, exc)
        return False


def _index_counts(ctx: AppContext, user_id: int, account_id: int) -> dict[str, Folder]:
    """The folders whose counts the index gives (``counted_folders``); none when it cannot be
    read (``_index_read_failed``), so that STATUS gives them all."""
    try:
        with ctx.session_maker() as db:
            return index_reads.counted_folders(db, user_id, account_id)
    except Exception as exc:
        _index_read_failed(user_id, exc)
        return {}


def _label_counts(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    listed: Sequence[Folder],
    held: Mapping[str, Folder],
) -> dict[str, tuple[int, int]] | None:
    """A Gmail account's counts per label from All Mail's rows (``label_counts``), when the
    index holds All Mail whole; None when it does not or cannot be read
    (``_index_read_failed``)."""
    every = next((f for f in listed if f.role == "all" and f.path in held), None)
    if every is None:
        return None
    try:
        with ctx.session_maker() as db:
            return index_reads.label_counts(db, user_id, account_id, every.path)
    except Exception as exc:
        _index_read_failed(user_id, exc)
        return None


def _tail_page(
    connections: MailConnections,
    live: _LiveRead,
    tail: Sequence[index_reads.TailEntry],
    query: SearchQuery | None,
    zone: TimeZoneName,
    messages: Sequence[MessageSummary],
    remaining: int,
    *,
    cursor: str | None,
    failures: Sequence[PageFailure],
    conversations: Sequence[Conversation] | None = None,
) -> Page:
    """``messages`` from the index, then up to ``remaining`` more read live from the ``tail``:
    the folders whose mail before their age-limit day the index leaves out (``BEFORE`` that
    day), from ``cursor``, the live read's; ``failures`` as ``read_page``'s
    ``account_failures``. The query's days are the user's (``zone``), as on the index: the
    server is asked a day more on each side (``tail_query``) and what falls outside them is
    dropped (``in_days``), reading on until the page is full or the tail ends. With
    ``conversations`` (those of ``messages``), a page of conversations, each message read live
    alone."""
    if remaining <= 0:
        start = index_reads.IndexCursor.tail_from(tail, None, failures, HOST_CODES)
        return index_reads.page_of(messages, conversations, start.encode(), failures)
    criteria, refused = _tail_criteria(connections, tail, query)
    kept: list[MessageSummary] = []
    after, carried = cursor, [*failures, *refused] if cursor is None else failures
    while True:
        page = live(
            list(criteria),
            criteria,
            limit=remaining - len(kept),
            cursor=after,
            account_failures=carried,
        )
        kept += [summary for summary in page.messages if index_reads.in_days(summary, query, zone)]
        after = page.next_cursor
        if after is None or len(kept) >= remaining:
            break
        carried = ()  # the cursor carries them on
    following = index_reads.IndexCursor.tail_from(tail, after, (), HOST_CODES)
    grouped = (
        None
        if conversations is None
        else [*conversations, *(Conversation.single(summary) for summary in kept)]
    )
    return index_reads.page_of(
        [*messages, *kept],
        grouped,
        None if after is None else following.encode(),
        page.failures,
    )


def _as_archives(
    picked: Sequence[index_reads.IndexSource], archives: Collection[Source]
) -> list[index_reads.IndexSource]:
    """``picked`` with Gmail's All Mail read as *All archive* where ``archives`` names it: its
    rows without ``index_reads.NOT_ARCHIVED``'s, nothing read live."""
    return [
        replace(s, without=index_reads.NOT_ARCHIVED, live=())
        if s.labels is None and Source(s.account, s.folder) in archives
        else s
        for s in picked
    ]


def _split_indexed(
    db: Session,
    user_id: int,
    wanted: Sequence[Source],
    gmail: Callable[[int], bool],
    listing: Callable[[int], Sequence[Folder]],
) -> tuple[list[index_reads.IndexSource], list[Source]] | None:
    """``wanted`` as the index reads those it holds, and those it does not; None when it holds
    none of them (or a source cannot be told: the read goes live). The rows are read once."""
    rows = index_reads.ready_rows(db, user_id, [source.account for source in wanted])
    held: list[Source] = []
    off: list[Source] = []
    for source in dict.fromkeys(wanted):
        try:
            one = index_reads.held_row(source, rows, gmail=gmail, listing=listing)
        except MailError, PasswordMissing:
            one = None  # the live read says why
        (off if one is None else held).append(source)
    if not held:
        return None
    indexed = index_reads.index_sources(db, user_id, held, gmail=gmail, listing=listing, rows=rows)
    return None if indexed is None else (indexed, off)


def _mixed_page(
    ctx: AppContext,
    connections: MailConnections,
    live: _LiveRead,
    user_id: int,
    picked: Sequence[index_reads.IndexSource],
    tail: Sequence[index_reads.TailEntry],
    query: SearchQuery | None,
    zone: TimeZoneName,
    limit: int,
    *,
    key: index_reads.Key | None,
    cursor: str | None,
    failures: Sequence[PageFailure],
    group: bool,
    oldest: bool = False,
) -> Page:
    """The index's rows of ``picked`` after ``key`` and the ``tail``'s folders read live from
    ``cursor`` (mailroom-core's; the folders off the index whole, those under an age limit before
    their day), merged newest first by arrival, as mailroom-core merges folders: a page of a
    search whose folders are not all on the index reads only those live. The cursor goes on in
    both, the live read from below the last message shown of each folder. With ``group``,
    conversations from the index, each message read live alone. ``oldest``: oldest first, only
    without a ``tail``."""
    rows: list[index_reads.Row] = []
    if picked:
        with ctx.session_maker() as db:
            rows = index_reads.read_page_rows(
                db,
                user_id,
                picked,
                query,
                zone=zone,
                limit=limit + 1,
                after=key,
                oldest=oldest,
                group=group,
                listing=connections.folders,
            )
    fetched: tuple[MessageSummary, ...] = ()
    page_failures = list(failures)
    following_live: str | None = None
    if tail:
        criteria, refused = _tail_criteria(connections, tail, query)
        read = live(
            list(criteria),
            criteria,
            limit=limit,
            cursor=cursor,
            account_failures=[*failures, *refused] if cursor is None else (),
        )
        fetched, following_live = read.messages, read.next_cursor
        page_failures = list(read.failures)

    shown: list[tuple[MessageSummary, Conversation | None]] = []
    taken_rows = 0
    consumed = 0
    while len(shown) < limit:
        row = rows[taken_rows] if taken_rows < len(rows) else None
        if consumed < len(fetched) and not index_reads.in_days(fetched[consumed], query, zone):
            consumed += 1
            continue
        message = fetched[consumed] if consumed < len(fetched) else None
        if message is None and following_live is not None:
            break  # the live read may hold newer mail than the rows left: the next page reads it
        if row is not None and (message is None or row[1][0] >= _arrival(message)):
            shown.append((row[0], row[2]))
            taken_rows += 1
        elif message is not None:
            shown.append((message, Conversation.single(message) if group else None))
            consumed += 1
        else:
            break

    more_rows = len(rows) > taken_rows
    sources = tuple(picked) if more_rows else ()
    last_key = rows[taken_rows - 1][1] if taken_rows else key
    if consumed == len(fetched):
        live_cursor = following_live
    else:
        live_cursor = _live_cursor_after(
            cursor, tail, fetched[:consumed], fetched, following_live, page_failures
        )
    left = tuple(tail) if live_cursor is not None else ()
    following = None
    if sources or left:
        mixed = index_reads.IndexCursor.mixed(
            sources, last_key, left, live_cursor, page_failures, HOST_CODES
        )
        following = replace(mixed, oldest=oldest).encode()
    messages = [summary for summary, _ in shown]
    conversations = [c for _, c in shown if c is not None] if group else None
    return index_reads.page_of(messages, conversations, following, page_failures, oldest=oldest)


def _arrival(summary: MessageSummary) -> datetime:
    """When a message read live arrived, as the index's key compares it."""
    at = summary.received or summary.date
    return at if at is not None else datetime.min.replace(tzinfo=UTC)


def _live_cursor_after(
    cursor: str | None,
    tail: Sequence[index_reads.TailEntry],
    consumed: Sequence[MessageSummary],
    fetched: Sequence[MessageSummary],
    following: str | None,
    failures: Sequence[PageFailure],
) -> str:
    """mailroom-core's cursor for the live read going on below the messages ``consumed`` (the
    first of those ``fetched``, its page whose own cursor is ``following`` and whose failures
    are ``failures``), rather than below the whole page: per folder, under the lowest UID
    consumed, else where it stood. The failures go on with it, the read's own when it had no
    cursor of its own to carry them."""
    before = None if cursor is None else core.decode_cursor(cursor, HOST_CODES)
    ahead = [] if following is None else core.decode_cursor(following, HOST_CODES)
    failed = list(failures) if following is None else core.cursor_failures(following, HOST_CODES)
    positions: list[core.Position] = []
    for account, path, _ in tail:
        if any(f.account == account and f.folder == path for f in failed):
            continue
        previous = None
        if before is not None:
            previous = next((p for p in before if (p.account, p.folder) == (account, path)), None)
            if previous is None:
                continue  # read to its end on an earlier page
        mine = [m for m in fetched if (m.account, m.folder) == (account, path)]
        used = [m for m in consumed if (m.account, m.folder) == (account, path)]
        beyond = any((p.account, p.folder) == (account, path) for p in ahead)
        if len(mine) == len(used) and not beyond:
            continue
        if used:
            low = min(used, key=lambda m: m.uid)
            positions.append(core.Position(account, path, str(low.uid_validity), low.uid))
        else:
            positions.append(previous or core.Position(account, path, "", 0))
    return core.encode_cursor(positions, failed, HOST_CODES)


def _tail_criteria(
    connections: MailConnections,
    tail: Sequence[index_reads.TailEntry],
    query: SearchQuery | None,
) -> tuple[dict[Source, Criteria], list[PageFailure]]:
    """The criteria each folder of ``tail`` is read live with (``tail_query``'s, before its day),
    and the failures of those whose account refuses them (a negated attachment off Gmail): each
    such folder fails alone, as an account of a search read live does, the rest is read."""
    widened = index_reads.tail_query(query)
    criteria: dict[Source, Criteria] = {}
    refused: list[PageFailure] = []
    for account, path, day in tail:
        try:
            own = _live_criteria(connections, account, widened)
        except MailError as error:
            refused.append(PageFailure.of(account, path, error))
            continue
        criteria[Source(account, path)] = own if day is None else [*own, "BEFORE", day]
    return criteria, refused


def _live_criteria(
    connections: MailConnections, account: int, query: SearchQuery | None
) -> list[object]:
    """``query``'s criteria as a live search of ``account`` sends them; none for a list."""
    if query is None:
        return []
    gmail = query.asks_attachment() and connections.capabilities(account).gmail
    criteria = query.criteria(gmail=gmail)
    return [] if criteria == ["ALL"] else criteria


def read_headers(
    ctx: AppContext, user_id: int, ref: str, *, event: str, via: Via = "web"
) -> tuple[MessageView, AccountConfig]:
    """The message ``ref`` names for its headers (a one-character body window), and its
    account's config, for a call that acts on what the headers say; logged as ``event``."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    view = _call(
        ctx,
        user_id,
        accounts,
        event,
        via,
        message.account,
        lambda connections: core.read_message(connections, message, body_chars=1, account=account),
    )
    _keep_sender(ctx, HtmlKey.of(user_id, accounts.revision, message, remote=False), view)
    return view, account


def _keep_sender(ctx: AppContext, key: HtmlKey, view: MessageView) -> None:
    ctx.html_views.put_sender(key, remote_senders.verified_sender(view))


def checked_sender(ctx: AppContext, user_id: int, ref: str, *, via: Via = "web") -> str | None:
    """The message's one From, lowercase, when DMARC passed for it at its account's
    authentication server (``remote_senders.verified_sender``); None otherwise. As its last read
    found it while ``ctx.html_views`` keeps that (the message's content never changes), else read
    from its headers now."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    kept = ctx.html_views.sender(HtmlKey.of(user_id, accounts.revision, message, remote=False))
    if kept is None:
        view, _ = read_headers(ctx, user_id, ref, event="mail_sender_checked", via=via)
        return remote_senders.verified_sender(view)
    return kept or None


def shows_held(ctx: AppContext, db: Session, user_id: int, ref: str, *, via: Via = "web") -> bool:
    """Whether the message shows its remote images unasked, as ``db`` says now
    (``arrival_images.shown_unasked``)."""
    message = _message_ref(ctx, user_id, _accounts(ctx, user_id), ref)
    sources = message_html(ctx, user_id, ref, via=via).remote_sources
    return shown_unasked(db, user_id, message.account, message.folder, sources)


def _known_domains(ctx: AppContext, user_id: int, accounts: _Accounts) -> list[str]:
    """The user's own domains, then those they wrote to: what a sender's domain may be made to
    look like. Their own alone when the index cannot be read."""
    own = {
        identity.address.rpartition("@")[2].strip().lower()
        for account in accounts.ids()
        for identity in accounts.config(account).identities
    }
    written = ctx.written_domains.get(user_id)
    if written is None:
        try:
            with ctx.session_maker() as db:
                written = written_to(db, user_id)
        except SQLAlchemyError as exc:
            _index_read_failed(user_id, exc)
            return sorted(own)
        ctx.written_domains.put(user_id, written)
    return [*sorted(own), *written]


def read_message(
    ctx: AppContext,
    user_id: int,
    ref: str,
    *,
    offset: int = 0,
    include_quoted: bool = False,
    raw_headers: bool = False,
    remote_check: bool = False,
    marker: Marker | None = None,
    via: Via = "web",
) -> MessageView:
    """One message, its text body windowed by the user's ``body_chars`` from ``offset``, checked
    against its account's identities and authentication server, and its sender's domain against
    those the user knows (``_known_domains``); ``raw_headers``,
    ``remote_check`` and ``marker`` (by default none where quotes were left out) as for
    mailroom-core's ``read_message``. The remote check's pass is ``message_html``'s without
    ``remote``, kept in ``ctx.html_views`` for the HTML view that follows the read, unless a
    fresh one is there already; the message has it as its ``html_view`` either way."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    body_chars = accounts.limits.body_chars
    account = accounts.config(message.account)
    key = HtmlKey.of(user_id, accounts.revision, message, remote=False)
    known = _known_domains(ctx, user_id, accounts)
    kept = ctx.html_views.get(key) if remote_check else None
    keep = remote_check and kept is None
    view = _call(
        ctx,
        user_id,
        accounts,
        "mail_read",
        via,
        message.account,
        lambda connections: core.read_message(
            connections,
            message,
            offset=offset,
            include_quoted=include_quoted,
            body_chars=body_chars,
            raw_headers=raw_headers,
            remote_check=remote_check,
            inline_bytes=INLINE_IMAGE_BYTES if keep else None,
            marker=marker,
            account=account,
            known_domains=known,
        ),
    )
    if view.html_view is not None:
        ctx.html_views.put(key, view.html_view)
    elif kept is not None:
        view = replace(view, html_view=kept)
    _keep_sender(ctx, key, view)
    return view


def thread(ctx: AppContext, user_id: int, ref: str, *, limit: int = 30, via: Via = "web") -> Page:
    """The conversation of the message ``ref`` names, in its account."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_thread_read",
        via,
        message.account,
        lambda connections: core.thread_page(connections, message, limit=limit),
    )


def thread_key(
    ctx: AppContext, user_id: int, ref: str, *, via: Via = "web"
) -> tuple[MessageRef, core.ThreadKey]:
    """What ties the message ``ref`` names to its conversation (mailroom-core's ``thread_key``),
    with the ref parsed; reading it changes nothing."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    key = _call(
        ctx,
        user_id,
        accounts,
        "mail_thread_key_read",
        via,
        message.account,
        lambda connections: core.thread_key(connections, message),
    )
    return message, key


QUOTA_SECONDS: Final = 600.0
"""How long an account's quota is answered from ``Quotas`` before the server is asked again."""


@dataclass(frozen=True, slots=True)
class KeptQuota:
    expires: float
    quota: Quota | None


class Quotas:
    """The accounts' quotas as last read, each for ``QUOTA_SECONDS``, keyed by the account and
    the revision of its user's accounts, so that a changed account is read afresh. Failures are
    not kept."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._kept: dict[tuple[int, int], KeptQuota] = {}

    def get(self, account_id: int, revision: int) -> KeptQuota | None:
        """The kept quota; None when there is none still fresh."""
        with self._lock:
            kept = self._kept.get((account_id, revision))
            if kept is None or kept.expires <= self._clock():
                return None
            return kept

    def put(self, account_id: int, revision: int, quota: Quota | None) -> None:
        now = self._clock()
        with self._lock:
            self._kept = {key: kept for key, kept in self._kept.items() if kept.expires > now}
            self._kept[account_id, revision] = KeptQuota(now + QUOTA_SECONDS, quota)


def quota(
    ctx: AppContext, user_id: int, account_id: int, quotas: Quotas, *, via: Via = "web"
) -> Quota | None:
    """The quota the account's INBOX falls under, None when the server keeps none (no QUOTA);
    from ``quotas`` while it is fresh."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)
    kept = quotas.get(account_id, accounts.revision)
    if kept is not None:
        return kept.quota
    found = _call(
        ctx,
        user_id,
        accounts,
        "mail_quota",
        via,
        account_id,
        lambda connections: connections.quota(account_id),
    )
    quotas.put(account_id, accounts.revision, found)
    return found


def keywords(ctx: AppContext, user_id: int, account_id: int, *, via: Via = "web") -> bool:
    """Whether the account's server keeps keywords: mailroom-core's
    ``MailConnections.keywords`` (a read-write SELECT of INBOX, asked once while the user's
    connections last; never on Gmail)."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_keywords",
        via,
        account_id,
        lambda connections: connections.keywords(account_id),
    )


def folders_unread(
    ctx: AppContext, user_id: int, account_id: int, paths: Sequence[str], *, via: Via = "web"
) -> int | None:
    """The unread messages in any of the account's folders ``paths``, each counted once, where
    the folders' own counts would count one twice: on Gmail, those of All Mail (held whole on the
    index) carrying any of their labels, or All Mail's every one among them. None elsewhere,
    whose folders hold each message once, and when a folder is none of All Mail's (Spam, Trash)
    or the index cannot tell."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)

    def labels(connections: MailConnections) -> tuple[str, list[str] | None] | None:
        if not connections.capabilities(account_id).gmail:
            return None
        listed = connections.folders(account_id)
        every = next((f for f in listed if f.role == "all"), None)
        if every is None:
            return None
        wanted: list[str] = []
        for path in dict.fromkeys(paths):
            if path == every.path:
                return every.path, None
            here = next((f for f in listed if f.path == path), None)
            label = None if here is None else index_reads.gmail_label(here)
            if label is None:
                return None
            wanted.append(label)
        return every.path, wanted

    found = _call(ctx, user_id, accounts, "mail_folders_unread", via, account_id, labels)
    if found is None:
        return None
    try:
        with ctx.session_maker() as db:
            return index_reads.labels_unread(db, user_id, account_id, *found)
    except Exception as exc:
        _index_read_failed(user_id, exc)
        return None


def gmail(ctx: AppContext, user_id: int, account_id: int, *, via: Via = "web") -> bool:
    """Whether the account's server is Gmail (its capability, asked once while the user's
    connections last)."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_capabilities",
        via,
        account_id,
        lambda connections: connections.capabilities(account_id).gmail,
    )


WRITTEN_DOMAINS_SECONDS: Final = 300.0
KEYWORD_FAILURE_SECONDS: Final = 300.0
"""How long ``account_keywords`` leaves alone an account whose server refused the login or could
not be reached (``KeywordFailures``)."""
_KEPT_KEYWORD_FAILURES: Final = frozenset({"auth_failed", "unreachable", "internal_host"})


class KeywordFailures:
    """The accounts whose keywords could not be asked because their server refused the login or
    could not be reached, each for ``KEYWORD_FAILURE_SECONDS``, keyed by the account and the
    revision of its user's accounts: listings do not log in to them again meanwhile (a wrong
    password tried on each could get the account locked out), and a changed account is asked
    afresh."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._until: dict[tuple[int, int], float] = {}

    def failed(self, account_id: int, revision: int) -> bool:
        """Whether the account failed lately, under this revision."""
        with self._lock:
            return self._until.get((account_id, revision), 0.0) > self._clock()

    def put(self, account_id: int, revision: int) -> None:
        now = self._clock()
        with self._lock:
            self._until = {key: until for key, until in self._until.items() if until > now}
            self._until[account_id, revision] = now + KEYWORD_FAILURE_SECONDS


class WrittenDomains:
    """The domains each user wrote to (``written_to``) as last read, each for
    ``WRITTEN_DOMAINS_SECONDS``: every message read sets its sender against them, and the index's
    whole sent mail is read for them."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._kept: dict[int, tuple[float, list[str]]] = {}

    def get(self, user_id: int) -> list[str] | None:
        with self._lock:
            kept = self._kept.get(user_id)
            return None if kept is None or kept[0] <= self._clock() else kept[1]

    def put(self, user_id: int, domains: list[str]) -> None:
        now = self._clock()
        with self._lock:
            self._kept = {user: kept for user, kept in self._kept.items() if kept[0] > now}
            self._kept[user_id] = (now + WRITTEN_DOMAINS_SECONDS, domains)


def account_keywords(ctx: AppContext, user_id: int) -> dict[int, bool | None]:
    """``keywords`` for each of the user's accounts, asked side by side, ``KEYWORDS_SECONDS`` at
    most: None for one that cannot log in (no secrets key, no password that opens), that failed
    (lately: ``ctx.keyword_failures``) or that has not answered by then. Only the connection asking
    is cut then: the account's other reads and writes go on. Never refuses."""
    found: dict[int, bool | None] = dict.fromkeys(account_ids(ctx, user_id))
    if ctx.subkey is None:
        return found
    accounts = _accounts(ctx, user_id)
    failures = ctx.keyword_failures
    asked = [
        account
        for account in found
        if not failures.failed(account, accounts.revision)
        and not _missing_password(ctx, user_id, account)
    ]
    if not asked:
        return found

    def ask(connections: MailConnections) -> dict[int, bool]:
        finder = ThreadPoolExecutor(max_workers=min(len(asked), 8), thread_name_prefix="mail-kw")
        deadline = time.monotonic() + KEYWORDS_SECONDS
        threads: dict[int, int] = {}

        def ask_one(account: int) -> bool:
            threads[account] = threading.get_ident()
            # Never queued past the deadline: the connection freed then is another call's.
            return connections.keywords(account, wait=max(0.0, deadline - time.monotonic()))

        answers = {account: finder.submit(ask_one, account) for account in asked}
        wait(answers.values(), timeout=KEYWORDS_SECONDS)
        finder.shutdown(wait=False, cancel_futures=True)
        known: dict[int, bool] = {}
        for account, answer in answers.items():
            if not answer.done():
                if account in threads:
                    connections.interrupt(account, thread=threads[account])
                continue
            if answer.cancelled():
                continue
            error = answer.exception()
            if error is None:
                known[account] = answer.result()
            elif isinstance(error, MailError):
                if error.code in _KEPT_KEYWORD_FAILURES:
                    failures.put(account, accounts.revision)
            elif not isinstance(error, PasswordMissing):
                logger.error(
                    "mail_keywords_failed",
                    exc_info=error,
                    extra={"event": "mail_keywords_failed", "account_id": account},
                )
        return known

    with suppress(Refusal):
        found.update(_run(ctx, user_id, accounts, "mail_keywords", (), ask))
    return found


def account_ids(ctx: AppContext, user_id: int) -> Sequence[int]:
    """The user's account ids, in their order."""
    return _accounts(ctx, user_id).ids()


def account_by_name(ctx: AppContext, user_id: int, written: str) -> int | AllAccounts:
    """The account a search query's ``account:`` names: ``*``, an id (its digits; whether it is
    the user's is the search's to check), or the one account whose name, else login, it is,
    ignoring case. ``not_found`` when none is, ``invalid_argument`` when several are."""
    found = named_accounts(written, _accounts(ctx, user_id).loaded.settings.account)
    if found == EVERY:
        return ALL_ACCOUNTS
    if len(found) == 1:
        return found[0]
    if not found:
        raise Refusal("not_found", "not_found", "No account of yours has that name.", coded=True)
    message = "More than one account has that name: name it by its id."
    raise Refusal("invalid", "invalid_argument", message)


def attachment(
    ctx: AppContext, user_id: int, ref: str, part: str, *, via: Via = "web"
) -> Attachment:
    """An attachment, an inline part or the calendar part, at most the user's
    ``attachment_max_mb`` (``too_large`` beyond); ``not_found`` for any other part."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    max_bytes = int(accounts.limits.attachment_max_mb * 1024 * 1024)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_attachment_read",
        via,
        message.account,
        lambda connections: core.read_attachment(connections, message, part, max_bytes=max_bytes),
    )


def message_source(ctx: AppContext, user_id: int, ref: str, *, via: Via = "web") -> RawMessage:
    """The message's whole source, at most the user's ``attachment_max_mb`` (``too_large``
    beyond)."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    max_bytes = int(accounts.limits.attachment_max_mb * 1024 * 1024)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_source_read",
        via,
        message.account,
        lambda connections: core.read_source(connections, message, max_bytes=max_bytes),
    )


WHOLE_TEXT_CHARS: Final = 500_000
"""The most of a message's text ``whole_text`` gives, in UTF-16 units."""


def whole_text(ctx: AppContext, user_id: int, ref: str, *, via: Via = "web") -> MessageView:
    """The message with its text whole, quoted history and signature included, up to
    ``WHOLE_TEXT_CHARS``: what *Search on the device* looks in."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    return _call(
        ctx,
        user_id,
        accounts,
        "mail_text_read",
        via,
        message.account,
        lambda connections: core.read_message(
            connections,
            message,
            include_quoted=True,
            body_chars=WHOLE_TEXT_CHARS,
            marker=None,
            account=account,
        ),
    )


@dataclass(frozen=True, slots=True)
class Printable:
    """A message as its printable page shows it, with the zone its date is written in."""

    view: MessageView
    """Its whole text body, quotes included."""
    html: SafeHtml | None
    """Its HTML body sanitised, without remote images; None without one."""
    time_zone: str


def printable(ctx: AppContext, user_id: int, ref: str, *, via: Via = "web") -> Printable:
    """The message's headers and its whole body for printing: the HTML body sanitised as
    ``message_html`` does without ``remote``, else the text body."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)

    def work(connections: MailConnections) -> tuple[MessageView, SafeHtml | None]:
        view = core.read_message(
            connections,
            message,
            include_quoted=True,
            body_chars=core.MAX_BODY_BYTES,
            marker=None,
            account=account,
        )
        html = (
            core.html_view(connections, message, remote=False, max_inline_bytes=INLINE_IMAGE_BYTES)
            if view.has_html
            else None
        )
        return view, html

    view, html = _call(ctx, user_id, accounts, "mail_print_read", via, message.account, work)
    return Printable(view=view, html=html, time_zone=ctx.time_zone(user_id))


HTML_VIEW_SECONDS: Final = 60.0
"""How long a sanitised HTML view is answered from ``HtmlViews``."""
HTML_VIEW_CHARS: Final = 32 * 1024 * 1024
"""The sanitised HTML ``HtmlViews`` holds in all, in characters (its inlined images
included); the oldest views make room for a new one, and a larger one is not kept."""
SENDER_SECONDS: Final = 600.0
"""How long a message's verified sender is answered from ``HtmlViews``: the message read's
own, kept for the remote content its sender's trust may show (``checked_sender``)."""
SENDERS_KEPT: Final = 4096
"""The verified senders ``HtmlViews`` holds at most; the oldest make room for a new one."""
UNVERIFIED: Final = ""
"""A message kept as having no verified sender (``remote_senders.verified_sender`` was None)."""


@dataclass(frozen=True, slots=True)
class HtmlKey:
    """What a sanitised HTML view depends on: whose it is (the user, and the revision of their
    accounts, so that a changed account is read afresh), the message exactly (its ref's account,
    folder, UIDVALIDITY and UID, whose content never changes), whether remote images are kept,
    and whether as their own servers' (``direct``) or the image proxy's, then from the copies it
    holds alone (``held``)."""

    user_id: int
    revision: int
    account: int
    folder: str
    uid_validity: int
    uid: int
    remote: bool
    direct: bool = False
    held: bool = False

    @classmethod
    def of(
        cls,
        user_id: int,
        revision: int,
        message: MessageRef,
        *,
        remote: bool,
        direct: bool = False,
        held: bool = False,
    ) -> HtmlKey:
        return cls(
            user_id,
            revision,
            message.account,
            message.folder,
            message.uid_validity,
            message.uid,
            remote,
            remote and direct,
            remote and held,
        )


class HtmlViews:
    """Messages' sanitised HTML views as last made, each for ``HTML_VIEW_SECONDS`` and
    ``HTML_VIEW_CHARS`` in all, in this process's memory alone: opening a message reads it, then
    its frame (and a switch to the dark document) asks for the same view, which is not read and
    sanitised again. With them, each message's verified sender as its read found it
    (``SENDER_SECONDS``, ``SENDERS_KEPT``), for the frame that asks for remote content if its
    sender is trusted (``checked_sender``). Keyed per user (``HtmlKey``): never answered to
    another."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._kept: dict[HtmlKey, tuple[float, SafeHtml]] = {}
        self._senders: dict[HtmlKey, tuple[float, str]] = {}

    def sender(self, key: HtmlKey) -> str | None:
        """The message's kept verified sender, ``UNVERIFIED`` when it has none; None when
        nothing fresh is kept."""
        with self._lock:
            kept = self._senders.get(key)
            if kept is None or kept[0] <= self._clock():
                return None
            return kept[1]

    def put_sender(self, key: HtmlKey, sender: str | None) -> None:
        now = self._clock()
        with self._lock:
            kept = {k: v for k, v in self._senders.items() if v[0] > now and k != key}
            # Oldest first: a dict keeps insertion order.
            while len(kept) >= SENDERS_KEPT:
                kept.pop(next(iter(kept)))
            kept[key] = (now + SENDER_SECONDS, sender or UNVERIFIED)
            self._senders = kept

    def get(self, key: HtmlKey) -> SafeHtml | None:
        """The kept view; None when there is none still fresh."""
        with self._lock:
            kept = self._kept.get(key)
            if kept is None or kept[0] <= self._clock():
                return None
            return kept[1]

    def put(self, key: HtmlKey, view: SafeHtml) -> None:
        size = len(view.html)
        if size > HTML_VIEW_CHARS:
            return
        now = self._clock()
        with self._lock:
            kept = {k: v for k, v in self._kept.items() if v[0] > now and k != key}
            # Oldest first: a dict keeps insertion order.
            total = sum(len(v[1].html) for v in kept.values())
            for old in list(kept):
                if total + size <= HTML_VIEW_CHARS:
                    break
                total -= len(kept.pop(old)[1].html)
            kept[key] = (now + HTML_VIEW_SECONDS, view)
            self._kept = kept


def message_html(
    ctx: AppContext,
    user_id: int,
    ref: str,
    *,
    remote: bool = False,
    direct: bool = False,
    held: bool = False,
    via: Via = "web",
) -> SafeHtml:
    """The message's HTML body sanitised (mailroom-core's ``safe_html``), its ``cid:`` images
    inlined up to ``INLINE_IMAGE_BYTES``, remote images kept only with ``remote``, each then
    through the image proxy (``image_proxy.proxied_images``), or, for a user who turned it off
    (``direct``), from its own server; ``held``, from the proxy's copies alone, never fetched
    (``arrival_images.shown_unasked``); ``not_found`` without an HTML body. From
    ``ctx.html_views`` while it is fresh there, else read and kept there."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    key = HtmlKey.of(user_id, accounts.revision, message, remote=remote, direct=direct, held=held)
    kept = ctx.html_views.get(key)
    if kept is not None:
        return kept
    found = _call(
        ctx,
        user_id,
        accounts,
        "mail_html_read",
        via,
        message.account,
        lambda connections: core.html_view(
            connections,
            message,
            remote=remote,
            max_inline_bytes=INLINE_IMAGE_BYTES,
            remote_image=None
            if direct
            else proxied_images(ctx.image_key, user_id, time.time(), held=held),
        ),
    )
    ctx.html_views.put(key, found)
    return found
