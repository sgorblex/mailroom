"""Acting on every message a search matches (*select all matching*): counting them, then
flagging, moving or trashing them a batch at a time, over mailroom-core's ``count_matching``
and ``act_on_matching``."""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import replace
from typing import TYPE_CHECKING, Final, cast

from mailroom.accounts.service import require_subkey
from mailroom.audit import WEB, AuditTrail, Origin
from mailroom.errors import Refusal, mail_refusal
from mailroom.filters import changes
from mailroom.mail.index import writes as index_writes
from mailroom.mail.service._shared import (
    _Accounts,
    _accounts,
    _call,
    _missing_password,
    _run,
    _Stoppable,
    _usable,
)
from mailroom.mail.service.read import (
    ALL_ACCOUNTS,
    AllAccounts,
    _password_missing_failure,
    check_search,
    own_sources,
    password_checked,
)
from mailroom_core import mail as core
from mailroom_core.mail import BulkFlag, BulkMove, BulkResult, BulkTag, MatchCountError, Matching

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from mailroom.accounts.service import Via
    from mailroom.context import AppContext
    from mailroom_core.mail import (
        AuditItem,
        BulkAction,
        GroupResult,
        MailConnections,
        PageFailure,
        SearchQuery,
        Source,
    )

logger = logging.getLogger(__name__)

BULK_BATCH: Final = core.BULK_BATCH
BULK_MAX: Final = core.BULK_MAX


def _scope(
    ctx: AppContext,
    user_id: int,
    accounts: _Accounts,
    account: int | AllAccounts,
    folders: Mapping[int, Sequence[str]] | None = None,
) -> tuple[list[int], list[PageFailure]]:
    """The accounts a call searches, and over all of them (``ALL_ACCOUNTS``), or those
    ``folders`` names, those it cannot, without a password that opens (``password_missing``),
    as a search reports them."""
    if account != ALL_ACCOUNTS and folders is None:
        _usable(ctx, user_id, accounts, account)
        return [account], []
    wanted = accounts.ids() if folders is None else list(folders)
    if wanted:
        require_subkey(ctx.subkey)
    usable: list[int] = []
    skipped: list[PageFailure] = []
    for account_id in wanted:
        if _missing_password(ctx, user_id, account_id):
            skipped.append(_password_missing_failure(account_id, None))
        else:
            usable.append(account_id)
    return usable, skipped


def count_matching(
    ctx: AppContext,
    user_id: int,
    account: int | AllAccounts,
    folder: str,
    query: SearchQuery,
    *,
    subfolders: bool = False,
    action: BulkAction | None = None,
    sources: Sequence[Source] | None = None,
    via: Via = "web",
) -> Matching:
    """How many messages ``query`` matches in ``folder`` of one account or all, or in
    ``sources`` in their place (``_picked``), as ``search`` and
    ``search_folders`` read them; with ``action``, those it would change, the count
    ``act_on_matching`` takes. Over several accounts or ``sources`` one that cannot be searched
    is a failure and the others still count."""
    account, folder, folders = _picked(ctx, user_id, account, folder, sources, subfolders)
    check_search(folder if folders is None else "INBOX", query, subfolders=subfolders)
    accounts = _accounts(ctx, user_id)
    usable, skipped = _scope(ctx, user_id, accounts, account, folders)
    if not usable:
        return Matching(0, tuple(skipped))
    matching = _call(
        ctx,
        user_id,
        accounts,
        "mail_bulk_counted",
        via,
        account,
        lambda connections: core.count_matching(
            connections,
            usable,
            folder,
            query,
            subfolders=subfolders,
            action=action,
            folders=folders,
        ),
        on=usable,
    )
    failures = password_checked(ctx, user_id, [*skipped, *matching.failures])
    return replace(matching, failures=failures)


def act_on_matching(
    ctx: AppContext,
    user_id: int,
    account: int | AllAccounts,
    folder: str,
    query: SearchQuery,
    action: BulkAction,
    *,
    expected: int,
    selection: str | None = None,
    subfolders: bool = False,
    sources: Sequence[Source] | None = None,
    origin: Origin = WEB,
    all_failed: bool = False,
) -> BulkResult:
    """``action`` on up to ``BULK_BATCH`` of what ``count_matching`` with it finds, refused with
    ``count_changed`` (carrying ``matching``, the count now) unless it is ``expected``, and with
    ``too_many`` past ``BULK_MAX``: mailroom-core's ``act_on_matching``. The caller repeats it
    with the ``remaining`` count until none remain. Recorded per message as ``bulk_flag``,
    ``bulk_tag``, ``bulk_move`` or ``bulk_trash``, refusals and failed accounts too; logged with
    counts and codes only. The thread that does the work brings the mail index in step with what
    it did (``mailroom.mail.index.writes``), and wakes the automatic rule sets it concerns
    (``mailroom.filters.changes``). ``sources`` as ``count_matching``'s. ``selection``: refused
    also unless the messages are those the count, or the last call, named by it. A call none of
    whose folders succeeds raises the first one's failure, or with ``all_failed`` answers them
    all."""
    account, folder, folders = _picked(ctx, user_id, account, folder, sources, subfolders)
    check_search(folder if folders is None else "INBOX", query, subfolders=subfolders)
    event = "mail_bulk_acted"
    name = (
        "bulk_flag"
        if isinstance(action, BulkFlag)
        else "bulk_tag"
        if isinstance(action, BulkTag)
        else "bulk_move"
        if isinstance(action, BulkMove)
        else "bulk_trash"
    )
    trail = AuditTrail(ctx.session_maker, user_id, origin, name)
    accounts = _accounts(ctx, user_id)
    usable, skipped = _scope(ctx, user_id, accounts, account, folders)
    trail.notes(_failed(failure) for failure in skipped)
    started = time.monotonic()
    result: BulkResult | None = None
    outcome = "ok"
    stop = threading.Event()

    def work(connections: MailConnections) -> BulkResult:
        items: list[AuditItem] = []
        groups: Sequence[GroupResult] = ()
        try:
            done = core.act_on_matching(
                cast("MailConnections", _Stoppable(connections, stop)),
                usable,
                folder,
                query,
                action,
                expected=expected,
                selection=selection,
                subfolders=subfolders,
                note=items.append,
                folders=folders,
            )
            groups = done.groups
        except MatchCountError as error:
            raise Refusal(
                "mail", error.code, error.message, extra={"matching": error.matching}
            ) from None
        finally:
            trail.notes(items)
            changes.wake_after(ctx.session_maker, user_id, changes.organized(items, groups))
        index_writes.organized(ctx.session_maker, user_id, items, done.groups)
        return done

    try:
        if usable:
            result = _run(ctx, user_id, accounts, event, usable, work, on_deadline=stop.set)
        elif expected != 0:
            refused = MatchCountError("count_changed", 0)
            raise Refusal("mail", refused.code, refused.message, extra={"matching": 0})
        else:
            result = BulkResult(0, 0, ())
        result = replace(
            result, failures=password_checked(ctx, user_id, [*skipped, *result.failures])
        )
        if not all_failed and result.groups and not any(group.ok for group in result.groups):
            error = next(group.error for group in result.groups if group.error is not None)
            raise mail_refusal(error.code, error.message)
        return result
    except Refusal as refusal:
        outcome = refusal.code
        raise
    finally:
        groups = () if result is None else result.groups
        logger.info(
            event,
            extra={
                "event": event,
                "user_id": user_id,
                "via": origin.via,
                "account_ids": usable,
                "expected": expected,
                "done": 0 if result is None else result.done,
                "remaining": None if result is None else result.remaining,
                "groups": len(groups),
                "failed_groups": sum(not group.ok for group in groups),
                "codes": sorted({group.error.code for group in groups if group.error is not None}),
                "outcome": outcome,
                "duration_ms": round((time.monotonic() - started) * 1000),
            },
        )


def _picked(
    ctx: AppContext,
    user_id: int,
    account: int | AllAccounts,
    folder: str,
    sources: Sequence[Source] | None,
    subfolders: bool,
) -> tuple[int | AllAccounts, str, dict[int, list[str]] | None]:
    """Where a call searches: ``account`` and ``folder``, or ``sources`` checked as the user's
    (``own_sources``: ``not_found`` for another's) as each account's folders, in their order. One
    source alone is read as its account and folder (its failure refused, as one folder's), but
    an account's every folder with ``subfolders``, which only sources take."""
    if sources is None:
        return account, "INBOX" if folder.upper() == "INBOX" else folder, None
    own = own_sources(ctx, user_id, sources)
    if len(own) == 1 and not (subfolders and own[0].folder == core.ALL_FOLDERS):
        return own[0].account, own[0].folder, None
    folders: dict[int, list[str]] = {}
    for source in own:
        folders.setdefault(source.account, []).append(source.folder)
    return account, folder, folders


def _failed(failure: PageFailure) -> AuditItem:
    return core.AuditItem(account=failure.account, folder=failure.folder, result=failure.code)
