"""How many messages a list's default filter hides (``docs/requirements/mail-client.md``,
*Default filters*): those of the folder or the view it does not match, counted as the list
counts them, by conversation when it groups them."""

from __future__ import annotations

from typing import TYPE_CHECKING

from mailroom.auth.users import time_zone_of
from mailroom.mail.index import reads as index_reads
from mailroom.mail.service._shared import _accounts, _call, _usable
from mailroom.mail.service.read import _indexed
from mailroom.mail.service.views import view_sources
from mailroom_core import mail as core
from mailroom_core.mail import SearchQuery, Source

if TYPE_CHECKING:
    from collections.abc import Sequence

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom.mail.index.reads import IndexSource
    from mailroom_core.mail import MailConnections


def _hidden(
    ctx: AppContext,
    user_id: int,
    held: Sequence[IndexSource],
    query: SearchQuery | None,
    filtered: SearchQuery,
    *,
    group: bool,
) -> int:
    """The rows of ``held`` matching ``query`` but not ``filtered`` (``query`` with the
    filter), or their conversations with ``group``."""
    with ctx.session_maker() as db:
        zone = time_zone_of(db, user_id)
        every = index_reads.count_held(db, user_id, held, query, zone=zone, conversations=group)
        kept = index_reads.count_held(db, user_id, held, filtered, zone=zone, conversations=group)
    return max(every - kept, 0)


def hidden_in_folder(
    ctx: AppContext,
    user_id: int,
    account_id: int,
    folder: str,
    filtered: SearchQuery,
    *,
    subfolders: bool = False,
    group: bool = False,
    via: Via = "web",
) -> int:
    """How many of the folder's messages (with ``subfolders``, its subfolders' too) the filter
    ``filtered`` leaves out: from the index when it holds every one of those folders ready
    (``group``: their conversations, as the list groups them), else counted on the server, each
    message alone, as a list read live shows them. A folder that cannot be read is refused with
    its error, as its list is."""
    accounts = _accounts(ctx, user_id)
    _usable(ctx, user_id, accounts, account_id)

    def count(connections: MailConnections) -> int:
        paths = core.read_folders(connections, account_id, folder, subfolders=subfolders)
        held = None
        if index_reads.readable(filtered) and _indexed(ctx, user_id, [account_id]):
            with ctx.session_maker() as db:
                held = index_reads.index_sources(
                    db,
                    user_id,
                    [Source(account_id, path) for path in paths],
                    gmail=lambda account: connections.capabilities(account).gmail,
                    listing=connections.folders,
                )
        if held is not None:
            return _hidden(ctx, user_id, held, None, filtered, group=group)
        every, kept = (
            core.count_matching(connections, [account_id], folder, query, subfolders=subfolders)
            for query in (SearchQuery(), filtered)
        )
        return max(every.total - kept.total, 0)

    return _call(ctx, user_id, accounts, "mail_hidden_counted", via, account_id, count)


def hidden_in_view(
    ctx: AppContext,
    user_id: int,
    sources: Sequence[Source],
    query: SearchQuery | None,
    filtered: SearchQuery,
    *,
    subfolders: bool = False,
    group: bool = False,
    via: Via = "web",
) -> int:
    """How many of a saved view's messages (those of ``sources`` matching ``query``, as
    ``view_messages`` reads them, from the index only) ``filtered``, ``query`` with the filter,
    leaves out; ``group`` as ``hidden_in_folder``'s. Sources of an account that is not the
    user's are left out."""
    accounts = _accounts(ctx, user_id)
    mine = [source for source in sources if accounts.has(source.account)]
    used = list(dict.fromkeys(source.account for source in mine))
    if not used:
        return 0

    def count(connections: MailConnections) -> int:
        with ctx.session_maker() as db:
            held, _, _ = view_sources(db, connections, user_id, mine, subfolders=subfolders)
        return _hidden(ctx, user_id, held, query, filtered, group=group)

    return _call(ctx, user_id, accounts, "mail_hidden_counted", via, "*", count, on=used)
