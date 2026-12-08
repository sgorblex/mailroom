"""The light check of the folders ``automatic`` rule sets run on that the mail index does not keep
(``check_rule_folders``): a STATUS of each, UIDNEXT and, with CONDSTORE, HIGHESTMODSEQ, against
what the last check read (``app.rule_folder_status``). New UIDs are mail arriving; a
HIGHESTMODSEQ that moved is a mark of some kind changing (but for what the new mail explains); on
a server without CONDSTORE, INBOX's watch hearing a FETCH of flags is. Both wake the rule sets
they concern, but what Mailroom did itself (``mailroom.filters.own``). A folder checked for the
first time (its rule set just enabled, say), or whose UIDVALIDITY changed, wakes them as mail
arriving would: what came meanwhile is not left unsorted.

With the mail client, the same check watches the folders the user's notifications cover that the
index does not keep, while the user has a device the new-mail push reaches
(``mailroom.push.new_mail``): its new UIDs, the newest ``PUSH_FETCHED`` of them fetched (headers
and flags, under EXAMINE), are recorded for the push as the sync records an indexed folder's, the
app's own arrivals told apart as ``wake_found`` tells them. A first check of such a folder only
reads where it stands: a push for mail older than the watch would be wrong.

The worker runs it every 5 minutes for each account with a runnable ``automatic`` rule set
(``dispatch_rule_folders``), with or without the mail client, or with such a folder to watch for
the push, and when the IDLE watch on INBOX
hears of a change (``mailroom.worker.idle``: the only rule sets' folder watched); under the
mailbox's lock, on the worker's pool: one LIST and one STATUS per folder, no SELECT. A folder the
index keeps (on Gmail, where All Mail is indexed, INBOX and the user's labels' folders too, not
Gmail's own such as Important or Starred) is the sync's: the check leaves it, and a watch's change
on it queues All Mail's sync.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from mailroom.accounts.store import AccountNotFound, load_accounts, user_store
from mailroom.config.features import features_from_env
from mailroom.filters.changes import Changes, names, wake_failed, wake_in
from mailroom.filters.own import Seen, wake_found
from mailroom.filters.transfers import inbox_folded
from mailroom.mail.connections import PasswordMissing, unusable
from mailroom.mail.index.reads import INBOX_LABEL, gmail_label
from mailroom.mail.notifications import folders_by_account
from mailroom.models import (
    AccountFilterSettings,
    MailIndexFolder,
    MailNotificationFolders,
    PushSubscription,
    RuleFolderStatus,
    RuleSet,
    RuleSetFolder,
    UserSession,
)
from mailroom.models.mail_index import inbox_rows
from mailroom.push import new_mail
from mailroom.push.devices import has_live_device
from mailroom_core.mail import MailError, indexed_messages

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from sqlalchemy.orm import Session

    from mailroom.filters.own import Maker
    from mailroom.worker.context import Mailboxes
    from mailroom_core.mail import Folder, IndexedMessage, MailConnections

logger = logging.getLogger(__name__)

MAX_ARRIVALS: Final = 1000
"""New UIDs told apart at most, the newest: a burst past it is told apart by them."""
PUSH_FETCHED: Final = 20
"""New UIDs of a folder watched for the push fetched at most, the newest: the push says of a
folder's first few one by one, and how many came past them."""


def rule_folders(db: Session, user_id: int, account_id: int) -> list[tuple[str, ...]]:
    """The folders of the runnable ``automatic`` rule sets on the account, as they name them (a
    rule set on chosen folders, those it chose there)."""
    from mailroom.worker.tasks import runnable_rule_sets

    rows = db.scalars(
        runnable_rule_sets("automatic")
        .with_only_columns(func.coalesce(RuleSetFolder.folder, RuleSet.folder))
        .where(RuleSet.user_id == user_id, AccountFilterSettings.account_id == account_id)
        .distinct()
    )
    return sorted(tuple(folder) for folder in rows)


def push_folders(db: Session, user_id: int) -> dict[int, list[str]]:
    """The folders the user's notifications cover, by account, while the push reaches a device of
    theirs, with the mail client: the check watches those the index does not keep."""
    if not features_from_env().mail or not has_live_device(db, user_id):
        return {}
    accounts = db.scalars(
        select(MailNotificationFolders.account_id).where(MailNotificationFolders.user_id == user_id)
    ).all()
    chosen = folders_by_account(db, user_id, accounts)
    return {account: [inbox_folded(each) for each in found] for account, found in chosen.items()}


def push_watched_accounts(db: Session) -> list[tuple[int, int]]:
    """The users and accounts with notification folders chosen, of users with a device whose
    session is live: the check may watch some of them for the push."""
    live = (
        select(PushSubscription.user_id)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(UserSession.expires_at > func.now())
    )
    rows = db.execute(
        select(MailNotificationFolders.user_id, MailNotificationFolders.account_id).where(
            MailNotificationFolders.user_id.in_(live)
        )
    )
    return [(user_id, account_id) for user_id, account_id in rows]


def check_rule_folders(
    db: Session,
    mailboxes: Mailboxes,
    user_id: int,
    account_id: int,
    *,
    idle: bool = False,
    marked: bool = False,
) -> None:
    """Check the account's folders of ``automatic`` rule sets off the index, and wake what their
    changes concern; ``idle``: a watch heard of one, and a folder the index keeps on Gmail queues
    All Mail's sync; ``marked``: INBOX's watch heard a FETCH. An account that cannot log in, or
    whose server fails, is left for the next check; one gone is left alone. Commits ``db``."""
    from mailroom.worker.tasks import queue_folder_sync

    wanted = rule_folders(db, user_id, account_id) if features_from_env().filters else []
    watched = set(push_folders(db, user_id).get(account_id, ()))
    if not wanted and not watched:
        _forget(db, user_id, account_id, ())
        db.commit()
        return
    indexed, every = _indexed(db, user_id, account_id)
    before = _statuses(db, user_id, account_id)
    db.commit()
    store = user_store(mailboxes.engine, user_id)
    fetched: dict[str, list[IndexedMessage]] = {}
    try:
        if unusable(store, mailboxes.subkey, account_id) is not None:
            return
        with mailboxes.lease(user_id, load_accounts(store).revision) as connections:
            gmail = connections.capabilities(account_id).gmail
            all_mail = every if gmail else None

            def ours(folder: Folder) -> bool:
                path = inbox_folded(folder.path)
                return any(names(path, segments) for segments in wanted)

            def pushed(folder: Folder) -> bool:
                return inbox_folded(folder.path) in watched

            def covered(folder: Folder) -> bool:
                if inbox_folded(folder.path) in indexed:
                    return True
                return all_mail is not None and _labelled(folder)

            listed = connections.folders(
                account_id, with_status=lambda f: (ours(f) or pushed(f)) and not covered(f)
            )
            for folder in listed:
                if folder.selectable and pushed(folder) and not covered(folder):
                    path = inbox_folded(folder.path)
                    uids = _new_uids(before.get(path), folder)[-PUSH_FETCHED:]
                    if uids:
                        fetched[path] = _fetch_new(connections, user_id, account_id, folder, uids)
    except (AccountNotFound, MailError, PasswordMissing) as exc:
        db.rollback()
        logger.info(
            "rule_folders_check_failed",
            extra={
                "event": "rule_folders_check_failed",
                "user_id": user_id,
                "account_id": account_id,
                "error": exc.code if isinstance(exc, MailError) else type(exc).__name__,
            },
        )
        return
    checked: list[str] = []
    for folder in listed:
        if not folder.selectable or not (ours(folder) or pushed(folder)):
            continue
        if covered(folder):
            if idle and all_mail is not None and ours(folder):
                queue_folder_sync(db, user_id, account_id, all_mail)
            continue
        path = inbox_folded(folder.path)
        checked.append(path)
        validity, uid_next = folder.uid_validity, folder.uid_next
        if validity is None or uid_next is None:
            continue  # STATUS failed: deleted meanwhile, say; the next check compares
        status = (validity, uid_next, folder.highest_modseq)
        _compare(
            db,
            user_id,
            account_id,
            path,
            status,
            marked=marked and path == "INBOX",
            wakes=ours(folder),
            fetched=fetched.get(path) if pushed(folder) else None,
        )
    _forget(db, user_id, account_id, checked)
    db.commit()


def _statuses(db: Session, user_id: int, account_id: int) -> dict[str, tuple[int, int]]:
    """What the last check read of each folder of the account: UIDVALIDITY and UIDNEXT."""
    rows = db.execute(
        select(
            RuleFolderStatus.folder, RuleFolderStatus.uid_validity, RuleFolderStatus.uid_next
        ).where(RuleFolderStatus.user_id == user_id, RuleFolderStatus.account_id == account_id)
    )
    return {folder: (validity, uid_next) for folder, validity, uid_next in rows}


def _new_uids(last: tuple[int, int] | None, folder: Folder) -> list[int]:
    """The UIDs that came since the last check (none at a first check, or of another
    UIDVALIDITY), at most ``MAX_ARRIVALS``."""
    if last is None or folder.uid_validity != last[0] or folder.uid_next is None:
        return []
    return list(range(max(last[1], folder.uid_next - MAX_ARRIVALS), folder.uid_next))


def _fetch_new(
    connections: MailConnections, user_id: int, account_id: int, folder: Folder, uids: Sequence[int]
) -> list[IndexedMessage]:
    """The new UIDs' headers and flags; none when the server fails (they are not pushed)."""
    assert folder.uid_validity is not None
    try:
        return list(
            indexed_messages(
                connections, account_id, folder.path, uids, uid_validity=folder.uid_validity
            )
        )
    except MailError as exc:
        logger.info(
            "push_folder_fetch_failed",
            extra={
                "event": "push_folder_fetch_failed",
                "user_id": user_id,
                "account_id": account_id,
                "error": exc.code,
            },
        )
        return []


def _labelled(folder: Folder) -> bool:
    """Whether the Gmail ``folder`` is read from All Mail's rows by a label they carry: INBOX and
    the user's labels' folders. Gmail's own (Important, Starred, Sent…) are left to the check: the
    sync wakes nothing for their labels."""
    label = gmail_label(folder)
    return label is not None and (label == INBOX_LABEL or not label.startswith("\\"))


def _indexed(db: Session, user_id: int, account_id: int) -> tuple[dict[str, int], int | None]:
    """The account's folders the index keeps, with the mail client: path and id; and, when it
    keeps it, the id of the folder INBOX's mail is stored in but INBOX (Gmail's All Mail:
    ``inbox_rows``)."""
    if not features_from_env().mail:
        return {}, None
    rows = db.scalars(
        select(MailIndexFolder).where(
            MailIndexFolder.user_id == user_id, MailIndexFolder.account_id == account_id
        )
    ).all()
    indexed = {inbox_folded(row.path): row.id for row in rows if row.enabled}
    main = (row.id for row in inbox_rows(rows) if row.enabled and row.path != "INBOX")
    return indexed, next(main, None)


def _compare(
    db: Session,
    user_id: int,
    account_id: int,
    path: str,
    status: tuple[int, int, int | None],
    *,
    marked: bool,
    wakes: bool = True,
    fetched: Sequence[IndexedMessage] | None = None,
) -> None:
    """Wake what the folder's change since its last check concerns (``wakes``: it is a folder of
    rule sets), record its new mail for the push (``fetched``: what was fetched of it, for a
    folder watched for the push), and keep what STATUS read (``status``: UIDVALIDITY, UIDNEXT,
    HIGHESTMODSEQ). A first check, or one of another UIDVALIDITY, wakes the folder's rule sets as
    mail arriving: what came since its last check, if any, is unknown; and records nothing.
    ``marked``: its watch heard a FETCH of flags, a mark of some kind where the server keeps no
    HIGHESTMODSEQ."""
    validity, uid_next, modseq = status
    row = db.get(RuleFolderStatus, (user_id, account_id, path))
    first = row is None or row.uid_validity != validity
    found: list[Seen] = []
    if row is not None and not first:
        if uid_next > row.uid_next:
            ids = {each.uid: each.message_id for each in fetched or ()}
            new = range(max(row.uid_next, uid_next - MAX_ARRIVALS), uid_next)
            found = [Seen(path, uid, arrived=True, message_id=ids.get(uid)) for uid in new]
        moved = (
            modseq is not None and row.highest_modseq is not None and modseq > row.highest_modseq
        )
        if wakes and (moved or (modseq is None and marked)):
            # New mail moves it too: the app's own arrivals since explain it as its marks do.
            found.append(Seen(path, some_mark=True, since=row.checked_at))
    values = {
        "uid_validity": validity,
        "uid_next": uid_next,
        "highest_modseq": modseq,
        "checked_at": func.now(),
    }
    statement = insert(RuleFolderStatus).values(
        user_id=user_id, account_id=account_id, folder=path, **values
    )
    db.execute(
        statement.on_conflict_do_update(
            index_elements=["user_id", "account_id", "folder"], set_=values
        )
    )
    if not (found or (first and wakes)):
        return
    makers: dict[int, Maker] = {}
    try:
        with db.begin_nested():
            if first:
                arrived = Changes()
                arrived.arrive(account_id, path)
                wake_in(db, user_id, arrived, echo=True)
            else:
                told = wake_found(db, user_id, account_id, validity, found)
                makers = {
                    each.uid: maker
                    for each, maker in zip(found, told, strict=True)
                    if each.arrived and each.uid is not None
                }
    except Exception as exc:
        wake_failed(user_id, exc)
    if fetched:
        _record_push(db, user_id, account_id, path, validity, fetched, makers)


def _record_push(
    db: Session,
    user_id: int,
    account_id: int,
    path: str,
    uid_validity: int,
    fetched: Sequence[IndexedMessage],
    makers: Mapping[int, Maker],
) -> None:
    """``new_mail.record_arrivals`` in a savepoint: one that fails costs those pushes only."""
    try:
        with db.begin_nested():
            new_mail.record_arrivals(
                db, user_id, account_id, path, uid_validity, fetched, makers, now=datetime.now(UTC)
            )
    except Exception as error:
        new_mail.record_failed(user_id, account_id, error)


def _forget(db: Session, user_id: int, account_id: int, kept: Sequence[str]) -> None:
    """Forget what the checks read of the account's folders but ``kept``."""
    db.execute(
        delete(RuleFolderStatus).where(
            RuleFolderStatus.user_id == user_id,
            RuleFolderStatus.account_id == account_id,
            RuleFolderStatus.folder.not_in(list(kept)),
        )
    )
