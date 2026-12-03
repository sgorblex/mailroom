"""The light check of the folders ``automatic`` rule sets run on that the mail index does not keep
(``check_rule_folders``): a STATUS of each, UIDNEXT and, with CONDSTORE, HIGHESTMODSEQ, against
what the last check read (``app.rule_folder_status``). New UIDs are mail arriving; a
HIGHESTMODSEQ that moved is a mark of some kind changing (but for what the new mail explains); on
a server without CONDSTORE, INBOX's watch hearing a FETCH of flags is. Both wake the rule sets
they concern, but what Mailroom did itself (``mailroom.filters.own``). A folder checked for the
first time (its rule set just enabled, say), or whose UIDVALIDITY changed, wakes them as mail
arriving would: what came meanwhile is not left unsorted.

The worker runs it every 5 minutes for each account with a runnable ``automatic`` rule set
(``dispatch_rule_folders``), with or without the mail client, and when the IDLE watch on INBOX
hears of a change (``mailroom.worker.idle``: the only rule sets' folder watched); under the
mailbox's lock, on the worker's pool: one LIST and one STATUS per folder, no SELECT. A folder the
index keeps (on Gmail, where All Mail is indexed, INBOX and the user's labels' folders too, not
Gmail's own such as Important or Starred) is the sync's: the check leaves it, and a watch's change
on it queues All Mail's sync.
"""

from __future__ import annotations

import logging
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
from mailroom.models import AccountFilterSettings, MailIndexFolder, RuleFolderStatus, RuleSet
from mailroom_core.mail import MailError

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.worker.context import Mailboxes
    from mailroom_core.mail import Folder

logger = logging.getLogger(__name__)

MAX_ARRIVALS: Final = 1000
"""New UIDs told apart at most, the newest: a burst past it is told apart by them."""


def rule_folders(db: Session, user_id: int, account_id: int) -> list[tuple[str, ...]]:
    """The folders of the runnable ``automatic`` rule sets on the account, as they name them."""
    from mailroom.worker.tasks import runnable_rule_sets

    rows = db.scalars(
        runnable_rule_sets("automatic")
        .with_only_columns(RuleSet.folder)
        .where(RuleSet.user_id == user_id, AccountFilterSettings.account_id == account_id)
        .distinct()
    )
    return sorted(tuple(folder) for folder in rows)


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

    wanted = rule_folders(db, user_id, account_id)
    if not wanted:
        _forget(db, user_id, account_id, ())
        db.commit()
        return
    indexed = _indexed(db, user_id, account_id)
    db.commit()
    store = user_store(mailboxes.engine, user_id)
    try:
        if unusable(store, mailboxes.subkey, account_id) is not None:
            return
        with mailboxes.lease(user_id, load_accounts(store).revision) as connections:
            gmail = connections.capabilities(account_id).gmail
            all_mail = next(iter(indexed.values())) if gmail and len(indexed) == 1 else None

            def ours(folder: Folder) -> bool:
                path = inbox_folded(folder.path)
                return any(names(path, segments) for segments in wanted)

            def covered(folder: Folder) -> bool:
                if inbox_folded(folder.path) in indexed:
                    return True
                return all_mail is not None and _labelled(folder)

            listed = connections.folders(
                account_id, with_status=lambda f: ours(f) and not covered(f)
            )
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
        if not folder.selectable or not ours(folder):
            continue
        if covered(folder):
            if idle and all_mail is not None:
                queue_folder_sync(db, user_id, account_id, all_mail)
            continue
        path = inbox_folded(folder.path)
        checked.append(path)
        validity, uid_next = folder.uid_validity, folder.uid_next
        if validity is None or uid_next is None:
            continue  # STATUS failed: deleted meanwhile, say; the next check compares
        status = (validity, uid_next, folder.highest_modseq)
        _compare(db, user_id, account_id, path, status, marked=marked and path == "INBOX")
    _forget(db, user_id, account_id, checked)
    db.commit()


def _labelled(folder: Folder) -> bool:
    """Whether the Gmail ``folder`` is read from All Mail's rows by a label they carry: INBOX and
    the user's labels' folders. Gmail's own (Important, Starred, Sent…) are left to the check: the
    sync wakes nothing for their labels."""
    label = gmail_label(folder)
    return label is not None and (label == INBOX_LABEL or not label.startswith("\\"))


def _indexed(db: Session, user_id: int, account_id: int) -> dict[str, int]:
    """The account's folders the index keeps, with the mail client: path and id."""
    if not features_from_env().mail:
        return {}
    rows = db.execute(
        select(MailIndexFolder.path, MailIndexFolder.id).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id == account_id,
            MailIndexFolder.enabled,
        )
    )
    return {inbox_folded(path): folder_id for path, folder_id in rows}


def _compare(
    db: Session,
    user_id: int,
    account_id: int,
    path: str,
    status: tuple[int, int, int | None],
    *,
    marked: bool,
) -> None:
    """Wake what the folder's change since its last check concerns, and keep what STATUS read
    (``status``: UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ). A first check, or one of another
    UIDVALIDITY, wakes the folder's rule sets as mail arriving: what came since its last check, if
    any, is unknown. ``marked``: its watch heard a FETCH of flags, a mark of some kind where the
    server keeps no HIGHESTMODSEQ."""
    validity, uid_next, modseq = status
    row = db.get(RuleFolderStatus, (user_id, account_id, path))
    first = row is None or row.uid_validity != validity
    found: list[Seen] = []
    if row is not None and not first:
        if uid_next > row.uid_next:
            new = range(max(row.uid_next, uid_next - MAX_ARRIVALS), uid_next)
            found = [Seen(path, uid, arrived=True) for uid in new]
        moved = (
            modseq is not None and row.highest_modseq is not None and modseq > row.highest_modseq
        )
        if moved or (modseq is None and marked):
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
    if not (found or first):
        return
    try:
        with db.begin_nested():
            if first:
                arrived = Changes()
                arrived.arrive(account_id, path)
                wake_in(db, user_id, arrived, echo=True)
            else:
                wake_found(db, user_id, account_id, validity, found)
    except Exception as exc:
        wake_failed(user_id, exc)


def _forget(db: Session, user_id: int, account_id: int, kept: Sequence[str]) -> None:
    """Forget what the checks read of the account's folders but ``kept``."""
    db.execute(
        delete(RuleFolderStatus).where(
            RuleFolderStatus.user_id == user_id,
            RuleFolderStatus.account_id == account_id,
            RuleFolderStatus.folder.not_in(list(kept)),
        )
    )
