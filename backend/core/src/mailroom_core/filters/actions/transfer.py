"""The action that moves messages to a folder of another account, once the run's session closed."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from itertools import batched
from typing import TYPE_CHECKING, ClassVar

from mailroom_core.filters.actions.action import Action
from mailroom_core.filters.selected import Landed
from mailroom_core.filters.spec.nodes import PATH, codecs
from mailroom_core.mail import (
    MAX_REFS,
    MailError,
    MessageRef,
    format_ref,
    mail_error,
    move_to_account,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Sequence

    from mailroom_core.filters.path import Path
    from mailroom_core.filters.report import TransferredMessage, TransferReport
    from mailroom_core.filters.selected import Selected
    from mailroom_core.mail import MailConnections, OrganizeResult

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class AccountTarget:
    """How a run moves messages to another account: connections serving both that account and
    the run's, the size a moved message may have (`move_to_account`'s `max_bytes`), and
    `copied`, called with the refs of each chunk's confirmed copies before their originals are
    removed (the host's record of what it put there: its loop guard); when it raises, those
    originals stay, and the moves left stop."""

    connections: MailConnections
    max_bytes: int
    copied: Callable[[Sequence[str]], None] | None = None


type AccountResolver = Callable[[int], AccountTarget]
"""The host's lookup of the account a `MoveToAccount` names, when the run moves to it: raises
`MailError` when the run may not move there."""


class MoveToAccount(Action):
    """Action that moves messages to `folder` of another account, `account`.

    During the run it only records the matched messages, which later filters of the run then no
    longer match, as after a move. Once the run's session has closed, they are moved by
    `mailroom_core.mail.move_to_account`, the original going to its account's Trash; the outcome
    per message goes into the filter's report (`transfers`). A message with no Message-ID or over
    the size cap is refused on its own, with its `reason`, and the others move. The folder's
    segments are joined with the target account's delimiter. The connections and the size cap
    are the host's, which `accounts` looks up (`load_filter(..., accounts=...)`); without it
    every message fails `unsupported`.
    """

    spec_type = "move_to_account"
    spec_codecs = codecs(folder=PATH)
    spec_host_args: ClassVar[frozenset[str]] = frozenset({"accounts"})

    def __init__(
        self, account: int, folder: Path, *, accounts: AccountResolver | None = None
    ) -> None:
        """Initialize a MoveToAccount action.

        Args:
            account: The id of the account to move to.
            folder: Its destination folder, resolved with that account's delimiter.
            accounts: The host's lookup of the account, when the run moves to it.

        Raises:
            TypeError: account is not an integer.
            ValueError: account is below 1.

        """
        if not isinstance(account, int) or isinstance(account, bool):
            raise TypeError(f"account must be an integer, got {type(account).__name__}")
        if account < 1:
            raise ValueError("account must be at least 1")
        self._account = account
        self._folder = folder
        self._accounts = accounts
        super().__init__(self._record, name=f"move to {folder.as_string()} in account {account}")

    def _record(self, selected: Selected, uids: Sequence[int]) -> None:
        context = selected.context
        refs = [
            format_ref(MessageRef(context.account, context.path, context.uid_validity, uid))
            for uid in uids
        ]
        taken = list(uids)
        selected.defer(taken, lambda: self._transfer(taken, refs, selected))

    def _transfer(self, uids: list[int], refs: list[str], selected: Selected) -> TransferReport:
        report: TransferReport = {
            "account": self._account,
            "folder": list(self._folder.segments),
            "messages": [],
            "new_refs": [],
            "error": None,
        }
        noted: set[int] = set()
        # A refusal of `copied` the moves left stop at: a copy it did not hear of could be moved on.
        stopped: list[BaseException] = []
        try:
            if self._accounts is None:
                raise MailError("unsupported", "Moves to another account are not available here.")
            target = self._accounts(self._account)
            delimiter = target.connections.delimiter(self._account)
            folder = self._folder.as_string(delimiter or ".")
            hook = None if target.copied is None else _stopping(target.copied, stopped)
            for chunk in batched(refs, MAX_REFS, strict=False):
                result = move_to_account(
                    target.connections,
                    chunk,
                    self._account,
                    folder,
                    removal="trash",
                    max_bytes=target.max_bytes,
                    refuse_each=True,
                    copied=hook,
                )
                _note(report, result, noted)
                selected.changed.update(_changed(result))
                _landed(result, selected.moved)
                if stopped:
                    raise stopped[0]
        except Exception as exc:
            # Logged by `mail_error`, never in the report: the transfers after it still run.
            error = mail_error(exc, self._account)
            report["error"] = report["error"] or f"{error.code}: {error.message}"
            report["messages"].extend(
                {"uid": uid, "result": error.code} for uid in uids if uid not in noted
            )
        moved = sum(message["result"] == "ok" for message in report["messages"])
        log.info("moved %s of %s message(s) to account %s", moved, len(uids), self._account)
        return report


def _stopping(
    copied: Callable[[Sequence[str]], None], stopped: list[BaseException]
) -> Callable[[Sequence[str]], None]:
    """`copied`, keeping in `stopped` what it raises."""

    def hear(refs: Sequence[str]) -> None:
        try:
            copied(refs)
        except Exception as error:
            stopped.append(error)
            raise

    return hear


def _changed(result: OrganizeResult) -> Iterator[tuple[int, str]]:
    """The folders `result` may have changed, each with its account: the copies' folder, and the
    originals' with the Trash they went to. A group that failed past its checks may have copied
    or removed some; one whose messages were all refused changed nothing."""
    for group in result.groups:
        if group.destination is None or group.destination_account is None:
            continue
        if not (group.count or group.new_refs or group.error is not None):
            continue
        yield group.destination_account, group.destination
        yield group.account, group.folder
        if group.trash is not None:
            yield group.account, group.trash


def _landed(result: OrganizeResult, moved: dict[tuple[int, str], Landed]) -> None:
    """Add to `moved` where `result`'s messages went, and how many: the copies' folder, and the
    originals' Trash."""
    for group in result.groups:
        if group.destination is None or group.destination_account is None:
            continue
        new_refs = group.new_refs or ()
        if group.count or new_refs:
            copies = moved.setdefault((group.destination_account, group.destination), Landed())
            copies.count += max(group.count, len(new_refs))
            copies.refs.extend(new_refs)
        if group.count and group.trash is not None:
            moved.setdefault((group.account, group.trash), Landed()).count += group.count


def _note(report: TransferReport, result: OrganizeResult, noted: set[int]) -> None:
    """`result`'s outcome per original message (why, for one refused on its own), its copies'
    refs and its first error, a refusal of one message included."""
    reasons = {uid: error for group in result.groups for uid, error in group.refused}
    for item in result.items:
        if item.source_account is not None or item.uid is None:
            continue  # a copy's item, in the target account
        message: TransferredMessage = {"uid": item.uid, "result": item.result}
        if item.removed is not None:
            message["removed"] = item.removed
        if item.copied is not None:
            message["copied"] = item.copied
        if item.uid in reasons:
            message["reason"] = reasons[item.uid].detail or reasons[item.uid].message
        report["messages"].append(message)
        noted.add(item.uid)
    for group in result.groups:
        report["new_refs"].extend(group.new_refs or ())
        for error in (group.error, *(error for _uid, error in group.refused)):
            if error is not None and report["error"] is None:
                report["error"] = f"{error.code}: {error.message}"
