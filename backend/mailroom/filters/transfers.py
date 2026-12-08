"""Filters that move to another account (the filter engine's ``move_to_account``): the target
checked when a filter is saved, a rule set enabled, and the run moves (``RunTargets``); the
ledger of the copies those moves made, which the target's runs leave alone (the loop guard); the
run's audit records of each message; and what removing the target account does.

Specification: ``docs/requirements/filters.md``, *Moves to another account*.
"""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert

from mailroom.accounts.store import AccountNotFound
from mailroom.audit import Entry
from mailroom.errors import Refusal
from mailroom.mail.connections import unusable
from mailroom.models import Filter, RuleSet, TransferLedger
from mailroom.models.filters import runs_on
from mailroom_core.filters import AccountTarget
from mailroom_core.mail import MailError, parse_ref

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping, Sequence

    from sqlalchemy.orm import Session

    from mailroom.accounts.store import UserAccounts
    from mailroom.reach import Reach
    from mailroom_core.crypto import SecretsSubkey
    from mailroom_core.mail import MailConnections
    from mailroom_core.store import AccountStore

logger = logging.getLogger(__name__)

ACTION: Final = "move_to_account"
LEDGER_DAYS: Final = 90
"""A copy stays in the ledger this long, unless its folder's UIDVALIDITY changes first."""

TARGET_NOT_FOUND: Final = "move_target_not_found"
SAME_ACCOUNT: Final = "move_target_same_account"
IN_BOTH: Final = "in_both_accounts"
"""Why a rule set whose moves left messages in both accounts was turned off."""
IN_BOTH_TEXT: Final = (
    "Some messages were copied to another account but not removed from here, so they are in "
    "both: check both accounts before you enable it again."
)
TARGET_REMOVED: Final = "move_target_removed"
TARGET_REMOVED_TEXT: Final = (
    "A filter moves mail to an account that was removed: change or remove it before you enable "
    "the rule set again."
)


def targets(node: object) -> set[int]:
    """The accounts a ``move_to_account`` anywhere in the spec ``node`` moves to."""
    if isinstance(node, list):
        return set().union(*(targets(item) for item in node))
    if not isinstance(node, dict):
        return set()
    found: set[int] = set()
    args = node.get("args")
    if node.get("type") == ACTION and isinstance(args, dict):
        account = args.get("account")
        if isinstance(account, int) and not isinstance(account, bool):
            found.add(account)
    for value in node.values():
        found |= targets(value)
    return found


def moving_beyond(db: Session, reach: Reach, rule_set_ids: Sequence[int]) -> set[int]:
    """Those of the rule sets with a filter, enabled or not, moving mail to an account beyond
    ``reach``: the caller is not told of them."""
    if not reach.narrowed:
        return set()
    rows = db.execute(
        select(Filter.rule_set_id, Filter.spec).where(Filter.rule_set_id.in_(rule_set_ids))
    )
    return {
        rule_set_id
        for rule_set_id, spec in rows
        if not all(map(reach.includes, targets(spec.get("action"))))
    }


def check_targets(
    accounts: UserAccounts, spec: Mapping[str, Any], account_id: int | frozenset[int] | None
) -> None:
    """Refuse a filter spec that moves to an account that is none of ``accounts``
    (``move_target_not_found``), or to an account its rule set runs on
    (``move_target_same_account``): its own (``account_id``), one of a rule set on chosen folders
    (a set), or any for a rule set for all accounts (None), which runs on whatever the target."""
    named = targets(spec.get("action"))
    if not named:
        return
    if account_id is None:
        msg = (
            "A rule set for all accounts also runs on the account it would move to: put the "
            "move in a rule set of each account instead."
        )
        raise Refusal("invalid", SAME_ACCOUNT, msg)
    if named & (account_id if isinstance(account_id, frozenset) else {account_id}):
        msg = "A filter cannot move mail to an account its rule set runs on: use move_to."
        raise Refusal("invalid", SAME_ACCOUNT, msg)
    owned = {account.id for account in accounts.settings.account}
    if not named <= owned:
        msg = "A filter can move mail only to another of your accounts."
        raise Refusal("invalid", TARGET_NOT_FOUND, msg)


def check_rule_set_targets(
    accounts: UserAccounts, rule_set: RuleSet, filters: Sequence[Filter]
) -> None:
    """``check_targets`` for each of ``filters``, the enabled ones of the rule set being turned
    on: a target removed since one was saved."""
    for row in filters:
        if row.enabled:
            check_targets(accounts, row.spec, runs_on(rule_set))


class RunTargets:
    """A real run's ``AccountResolver``: checks the target again when the move is made (the
    user's, not the run's own account, able to log in) and gives the run's ``connections``, the
    user's move cap (``max_bytes``) and ``copied``, which writes the copies to the ledger."""

    def __init__(
        self,
        store: AccountStore,
        subkey: SecretsSubkey | None,
        connections: MailConnections,
        account_id: int,
        max_bytes: int,
        copied: Callable[[Sequence[str]], None],
    ) -> None:
        self._store = store
        self._subkey = subkey
        self._connections = connections
        self._account_id = account_id
        self._max_bytes = max_bytes
        self._copied = copied

    def __call__(self, target: int) -> AccountTarget:
        if target == self._account_id:
            raise MailError("invalid_argument", "A filter cannot move to the account it runs on.")
        try:
            refused = unusable(self._store, self._subkey, target)
        except AccountNotFound:
            raise MailError("invalid_argument", "The account it moves to is gone.") from None
        if refused is not None:
            raise MailError("auth_failed", refused[1])
        return AccountTarget(self._connections, self._max_bytes, copied=self._copied)


_INBOX: Final = re.compile(r"^inbox(?=$|[/.])", re.IGNORECASE)
"""A leading INBOX segment, in any case, before the usual delimiters."""


def inbox_folded(path: str) -> str:
    """``path`` with a leading INBOX segment in capitals, as the folder's every name is one."""
    return _INBOX.sub("INBOX", path, count=1)


def ledger_copies(
    db: Session, user_id: int, refs: Sequence[str], *, message_id_hash: str | None = None
) -> None:
    """Add the messages ``refs`` name to the user's ledger (a move's copies, or a snoozed message
    brought back, ``mailroom.worker.snoozes``, with its Message-ID's ``message_id_hash``), and
    forget the entries older than ``LEDGER_DAYS``. Commits ``db``. Raises ``MailError``
    (``unsupported``) when the database refuses: the moves left then stop, a copy unrecorded
    being one a run could move on."""
    rows = []
    for text in refs:
        ref = parse_ref(text)
        rows.append(
            {
                "user_id": user_id,
                "account_id": ref.account,
                "folder": inbox_folded(ref.folder),
                "uid_validity": ref.uid_validity,
                "uid": ref.uid,
                "message_id_hash": message_id_hash,
            }
        )
    try:
        if rows:
            db.execute(insert(TransferLedger).values(rows).on_conflict_do_nothing())
        cutoff = datetime.now(UTC) - timedelta(days=LEDGER_DAYS)
        db.execute(
            delete(TransferLedger).where(
                TransferLedger.user_id == user_id, TransferLedger.created_at < cutoff
            )
        )
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.error(
            "ledger_write_failed",
            extra={"event": "ledger_write_failed", "user_id": user_id, "error": type(exc).__name__},
        )
        msg = "The copies could not be recorded, so the moves left were stopped."
        raise MailError("unsupported", msg) from None


def ledger_skip(
    db: Session, user_id: int, account_id: int, path: str, uid_validity: int
) -> set[int]:
    """The UIDs of ``path`` of the account a filter's move copied there: every run there leaves
    them alone. The folder's entries of another UIDVALIDITY go (its UIDs name other messages
    now). Commits ``db``."""
    stale = TransferLedger.uid_validity != uid_validity
    db.execute(delete(TransferLedger).where(*_of_ledger_folder(user_id, account_id, path), stale))
    uids = ledger_uids(db, user_id, account_id, path, uid_validity)
    db.commit()
    return uids


def ledger_uids(
    db: Session, user_id: int, account_id: int, path: str, uid_validity: int
) -> set[int]:
    """``ledger_skip``'s UIDs, read only, inside ``db``'s transaction: for a caller in the
    middle of its own (the index's sync, whose new rows these are not)."""
    return set(
        db.scalars(
            select(TransferLedger.uid).where(
                *_of_ledger_folder(user_id, account_id, path),
                TransferLedger.uid_validity == uid_validity,
            )
        )
    )


def ledger_message_ids(db: Session, user_id: int, account_id: int, path: str) -> set[str]:
    """The Message-ID hashes the ledger holds for ``path`` of the account, of any UIDVALIDITY,
    inside ``db``'s transaction."""
    return set(
        db.scalars(
            select(TransferLedger.message_id_hash).where(
                *_of_ledger_folder(user_id, account_id, path),
                TransferLedger.message_id_hash.is_not(None),
            )
        )
    )


def _of_ledger_folder(user_id: int, account_id: int, path: str) -> tuple[Any, ...]:
    return (
        TransferLedger.user_id == user_id,
        TransferLedger.account_id == account_id,
        TransferLedger.folder == inbox_folded(path),
    )


def rename_in_ledger(
    db: Session, user_id: int, account_id: int, old: str, new: str, delimiter: str | None
) -> None:
    """Point the account's ledger entries of the folder ``old``, and of every folder under it, at
    ``new``, renamed. The caller commits."""
    if inbox_folded(old) == inbox_folded(new):
        return
    of_account = (TransferLedger.user_id == user_id, TransferLedger.account_id == account_id)
    db.execute(
        update(TransferLedger)
        .where(*of_account, TransferLedger.folder == inbox_folded(old))
        .values(folder=inbox_folded(new))
    )
    if delimiter:
        prefix = inbox_folded(old) + delimiter
        renamed = inbox_folded(new) + delimiter
        db.execute(
            update(TransferLedger)
            .where(*of_account, func.starts_with(TransferLedger.folder, prefix))
            .values(folder=renamed + func.substr(TransferLedger.folder, len(prefix) + 1))
        )


def forget_target(db: Session, user_id: int, account_id: int) -> list[int]:
    """The account is being removed: turn off the user's other rule sets with a filter moving to
    it (``move_target_removed``) and forget its ledger entries. The ids turned off; the caller
    commits."""
    rule_sets = db.scalars(
        select(RuleSet)
        .where(
            RuleSet.user_id == user_id,
            RuleSet.kind == "user",
            RuleSet.account_id.is_distinct_from(account_id),
        )
        .order_by(RuleSet.id)
        .with_for_update()
    ).all()
    by_id = {rule_set.id: rule_set for rule_set in rule_sets}
    targeting: set[int] = set()
    if by_id:
        for row in db.scalars(select(Filter).where(Filter.rule_set_id.in_(by_id))):
            if account_id in targets(row.spec.get("action")):
                targeting.add(row.rule_set_id)
    for rule_set_id in sorted(targeting):
        rule_set = by_id[rule_set_id]
        rule_set.enabled = False
        rule_set.disabled_reason = f"{TARGET_REMOVED}: {TARGET_REMOVED_TEXT}"
    db.execute(
        delete(TransferLedger).where(
            TransferLedger.user_id == user_id, TransferLedger.account_id == account_id
        )
    )
    return sorted(targeting)


def left_in_both(result: Mapping[str, Any]) -> bool:
    """Whether a run's moves to another account left a message in both accounts: copied, then
    not removed from where it was."""
    return any(
        message.get("removed") == "failed"
        for entry in result.get("filters", [])
        for transfer in entry.get("transfers", [])
        for message in transfer.get("messages", [])
    )


def moves_only(entry: Mapping[str, Any]) -> bool:
    """Whether a filter's action is a move to another account alone, whose records are then its
    transfers' (``transfer_records``)."""
    spec = entry.get("spec")
    action = spec.get("action") if isinstance(spec, dict) else None
    return isinstance(action, dict) and action.get("type") == ACTION


def transfer_records(
    entry: Mapping[str, Any],
    about: Mapping[str, Any],
    summaries: Mapping[int, Mapping[str, Any]],
    *,
    account_id: int,
    rule_set_id: int,
    run_id: int,
) -> Iterator[Entry]:
    """A filter's moves to another account, for the audit trail as the mail client's are: per
    message its result (``ok`` or the error code, a refusal of the target included), how it
    left (``removed``), whether it was ``copied`` when it failed and why one was refused on its
    own (``reason``), under the run's account; each copy made, under the target's.
    ``summaries``: the matched messages' sender, date and subject hash by UID."""
    record = partial(Entry, actor="filter", action=ACTION, rule_set_id=rule_set_id, run_id=run_id)
    for transfer in entry.get("transfers", []):
        target = transfer.get("account")
        destination = "/".join(transfer.get("folder") or [])
        moved = {"destination": destination, "destination_account": target}
        for message in transfer.get("messages", []):
            uid = message.get("uid")
            detail: dict[str, Any] = {**about, **summaries.get(uid, {"uid": uid}), **moved}
            for key in ("removed", "copied", "reason"):
                if key in message:
                    detail[key] = message[key]
            yield record(account_id=account_id, result=str(message.get("result")), detail=detail)
        for text in transfer.get("new_refs", []):
            try:
                ref = parse_ref(text)
            except MailError:
                continue
            detail = {
                "folder": ref.folder,
                "uid": ref.uid,
                "source_account": account_id,
                "source_folder": about.get("folder"),
                "filter_id": about.get("filter_id"),
                "filter": about.get("filter"),
            }
            yield record(account_id=ref.account, result="ok", detail=detail)
