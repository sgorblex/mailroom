"""What the app's own actions changed in folders, and the automatic rule sets that wakes: a message
moved, archived, marked or sent, from the web or an agent, in bulk or not, and what a filter run
did. Not a draft saved, a snoozed message brought back or a vacation reply.

Only what the server confirmed counts: a change refused, failed or unsure wakes nothing here. It
needs neither the mail index nor the mail server: a path is compared with each rule set's segments,
which name it when joined by one character none of them holds (``names``). On Gmail a mark is
also one in the folders of the message's other labels: on All Mail's messages (a list gives All
Mail's refs), those their rows on the index carry; on another folder's, whose UIDs the index cannot
place, any label's folder.

What woke rule sets is also kept a short while as the app's own (``mailroom.filters.own``), so that
the index's sync, finding it on the server, does not take it for another client's.

Specification: ``docs/requirements/filters.md`` (*Automatic rule sets*).
"""

from __future__ import annotations

import logging
from collections import defaultdict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import BigInteger, any_, bindparam, func, select, update
from sqlalchemy.dialects.postgresql import ARRAY

from mailroom.accounts.handled import handled_mark
from mailroom.config.features import features_from_env
from mailroom.filters.transfers import inbox_folded
from mailroom.filters.wake import ARRIVED, MAX_DEPTH, FolderChange, Marks
from mailroom.models import (
    AccountFilterSettings,
    FilterRun,
    MailIndexFolder,
    MailIndexMessage,
    RuleSet,
)
from mailroom.push.devices import has_live_device
from mailroom_core.filters import Flag
from mailroom_core.mail import parse_ref

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from sqlalchemy.orm import Session, sessionmaker

    from mailroom.filters.wake import Cause
    from mailroom_core.filters import Landed
    from mailroom_core.mail import AuditItem, GroupResult, MessageRef

logger = logging.getLogger(__name__)

type Key = tuple[int, str]
"""An account's folder: its id and the folder's path."""

_SEEN: Final = "\\Seen"
_FLAGGED: Final = "\\Flagged"
_ANSWERED: Final = "\\Answered"
_TO_SORT: Final = Flag.TO_SORT.value.flagname.decode()
_HANDLED: Final = "handled"
_INBOX_LABEL: Final = "\\Inbox"
_MARKING: Final[dict[str, tuple[str, bool]]] = {
    "mark_as_read": (_SEEN, True),
    "mark_as_unread": (_SEEN, False),
    "star": (_FLAGGED, True),
    "unstar": (_FLAGGED, False),
    "mark_as_answered": (_ANSWERED, True),
    "mark_as_unanswered": (_ANSWERED, False),
    "mark_to_sort": (_TO_SORT, True),
    "unmark_to_sort": (_TO_SORT, False),
    "mark_handled": (_HANDLED, True),
    "unmark_handled": (_HANDLED, False),
}
"""The filter actions that set (True) or clear a mark."""
_LEAVING: Final = frozenset({"move_to", "trash", "junk", "delete", "move_to_account"})
"""The filter actions that take a message out of the folder."""
_TAGGING: Final = frozenset({"add_tag", "remove_tag"})
"""The filter actions that change a message's tags: no mark a rule set waits on, so they wake
none."""
_MARKERS: Final = {"starred": _FLAGGED, "handled": _HANDLED}


@dataclass(slots=True)
class Arrived:
    """Messages that arrived in a folder: how many, and where known their UIDs there (COPYUID) and
    their Message-IDs."""

    count: int = 0
    uid_validity: int | None = None
    uids: set[int] = field(default_factory=set)
    message_ids: set[str] = field(default_factory=set)


@dataclass(slots=True)
class Marked:
    """Marks set and cleared on messages of a folder: those of ``uids``, or every one when it is
    empty."""

    marked: set[str] = field(default_factory=set)
    cleared: set[str] = field(default_factory=set)
    uids: set[int] = field(default_factory=set)
    some: bool = False
    """Some mark changed too, which one unknown."""

    @property
    def change(self) -> FolderChange:
        return FolderChange(
            marked=_marks(self.marked), cleared=_marks(self.cleared), some_mark=self.some
        )


def _marks(names: set[str]) -> Marks:
    return Marks(flags=frozenset(names - {_HANDLED}), handled=_HANDLED in names)


@dataclass(slots=True)
class Changes:
    """Changes confirmed in folders, gathered per folder: a bulk call wakes a rule set once."""

    arrived: dict[Key, Arrived] = field(default_factory=dict)
    marked: dict[Key, Marked] = field(default_factory=dict)
    left: set[Key] = field(default_factory=set)
    """Folders messages were moved out of: kept, never woken for."""

    def __bool__(self) -> bool:
        return bool(self.arrived or self.marked)

    def arrive(
        self,
        account_id: int,
        path: str,
        count: int = 1,
        *,
        refs: Iterable[str] = (),
        message_ids: Iterable[str | None] = (),
    ) -> None:
        """``count`` messages arrived in the folder; ``refs`` there and ``message_ids`` where
        known."""
        here = self.arrived.setdefault((account_id, inbox_folded(path)), Arrived())
        here.count += count
        self.identify(account_id, path, refs=refs, message_ids=message_ids)

    def identify(
        self,
        account_id: int,
        path: str,
        *,
        refs: Iterable[str] = (),
        message_ids: Iterable[str | None] = (),
    ) -> None:
        """Where messages that arrived in the folder are (``refs``), and their ``message_ids``."""
        here = self.arrived.get((account_id, inbox_folded(path)))
        if here is None:
            return
        here.message_ids.update(each for each in message_ids if each)
        for ref in refs:
            parsed = parse_ref(ref)
            if here.uid_validity is None:
                here.uid_validity = parsed.uid_validity
            if parsed.uid_validity == here.uid_validity:
                here.uids.add(parsed.uid)

    def mark(
        self, account_id: int, path: str, marks: Mapping[str, bool], uids: Iterable[int] = ()
    ) -> None:
        """``marks`` were set (True) or cleared on messages of the folder, ``uids`` when known."""
        if not marks:
            return
        here = self.marked.setdefault((account_id, inbox_folded(path)), Marked())
        for name, wanted in marks.items():
            (here.marked if wanted else here.cleared).add(name)
        here.uids.update(uids)

    def leave(self, account_id: int, path: str) -> None:
        """Messages were moved out of the folder."""
        self.left.add((account_id, inbox_folded(path)))

    def mark_some(self, account_id: int, path: str) -> None:
        """A mark of some kind changed in the folder, which one unknown."""
        self.marked.setdefault((account_id, inbox_folded(path)), Marked()).some = True


def organized(items: Iterable[AuditItem], groups: Iterable[GroupResult]) -> Changes:
    """What an organize or bulk call did: its audit ``items`` and its ``groups``."""
    changes = Changes()
    for item in items:
        if item.result != "ok" or item.folder is None:
            continue
        if item.source_account is not None:  # the copy a move from another account made
            changes.arrive(item.account, item.folder, message_ids=[item.message_id])
        elif item.destination_account is not None:
            changes.leave(item.account, item.folder)
        elif item.destination is not None:
            changes.arrive(item.account, item.destination, message_ids=[item.message_id])
            changes.leave(item.account, item.folder)
        elif item.uid is not None:
            asked = {_SEEN: item.seen, _FLAGGED: item.flagged, _HANDLED: item.handled}
            marks = {name: wanted for name, wanted in asked.items() if wanted is not None}
            changes.mark(item.account, item.folder, marks, [item.uid])
    for group in groups:
        if group.trash is not None and group.count:
            changes.arrive(group.account, group.trash, group.count)
        if group.destination is not None and group.new_refs:
            account = group.destination_account or group.account
            changes.identify(account, group.destination, refs=group.new_refs)
    return changes


def marked_read(account_id: int, path: str) -> Changes:
    """Messages of the folder were marked read."""
    changes = Changes()
    changes.mark(account_id, path, {_SEEN: True})
    return changes


def sent(account_id: int, sent_in: str | None, answered: MessageRef | None) -> Changes:
    """A send was delivered: filed in ``sent_in`` (None: not filed), and ``answered`` marked so."""
    changes = Changes()
    if sent_in is not None:
        changes.arrive(account_id, sent_in)
    if answered is not None:
        changes.mark(answered.account, answered.folder, {_ANSWERED: True}, [answered.uid])
    return changes


@dataclass(slots=True)
class RunDone:
    """What a run did, filled as it goes, so that one that fails part way keeps it."""

    marker: str
    """Its rule set's."""
    actions: Sequence[object]
    """Its filters' actions, as their specs have them."""
    changed: set[Key] = field(default_factory=set)
    """``Folder.run_into``'s: the folders it changed or may have."""
    moved: dict[Key, Landed] = field(default_factory=dict)
    """``Folder.run_into``'s: the folders that got messages, how many, with their refs there."""
    report: Mapping[str, Any] = field(default_factory=dict)

    def changes(self, account_id: int, folder: Sequence[str]) -> Changes:
        """What it did: mail arrived where it moved some, and marks on what stayed in its own
        ``folder``, by the filters that finished."""
        changes = Changes()
        for (account, path), landed in self.moved.items():
            changes.arrive(account, path, landed.count, refs=landed.refs)
        own = (path for account, path in self.changed if account == account_id)
        here = next((path for path in own if names(inbox_folded(path), folder)), None)
        if here is None:
            return changes
        if self._took_some():
            changes.leave(account_id, here)
        for entry, action in zip(self.report.get("filters", ()), self.actions, strict=False):
            matched = entry["matched"]
            if entry["executed"] and matched:
                marks = _left_marks(action, self.marker)
                changes.mark(account_id, here, marks, [summary["uid"] for summary in matched])
        return changes

    def _took_some(self) -> bool:
        """Whether the finished filters took messages out of the folder."""
        entries = zip(self.report.get("filters", ()), self.actions, strict=False)
        return any(
            entry["executed"] and entry["matched"] and _LEAVING.intersection(_action_types(action))
            for entry, action in entries
        )


def _left_marks(action: object, marker: str) -> dict[str, bool]:
    """The marks ``action`` sets (True) or clears on the messages it leaves in their folder, and
    ``marker`` cleared before it; none when it takes them out of it."""
    marks = {_MARKERS[marker]: False} if marker in _MARKERS else {}
    for name in _action_types(action):
        if name in _LEAVING:
            return {}
        if name in _MARKING:
            mark, wanted = _MARKING[name]
            marks[mark] = wanted
    return marks


def _action_types(action: object) -> list[str]:
    if not isinstance(action, dict):
        return []
    if "seq" in action:
        return [name for item in action["seq"] for name in _action_types(item)]
    return [str(action.get("type"))]


def names(path: str, segments: Sequence[str]) -> bool:
    """Whether ``segments`` name the folder ``path`` (INBOX in capitals) on some server: they are
    it, joined by one character none of them holds."""
    first, *rest = segments
    if not rest:
        return path == first
    if not path.startswith(first) or len(path) <= len(first):
        return False
    delimiter = path[len(first)]
    return path == delimiter.join(segments) and not any(delimiter in each for each in segments)


def wake_after(sessions: sessionmaker[Session], user_id: int, changes: Changes) -> None:
    """Wake the rule sets ``changes`` concern. Never raises: what changed already did."""
    if not changes:
        return
    try:
        with sessions() as db:
            wake_in(db, user_id, changes)
            db.commit()
    except Exception as exc:
        wake_failed(user_id, exc)


def wake_failed(user_id: int, exc: Exception) -> None:
    """Log that the rule sets a change concerned were not woken."""
    # Its text may quote anything, mail included: the log names its type only.
    logger.warning(
        "rule_set_wake_failed",
        extra={"event": "rule_set_wake_failed", "user_id": user_id, "error": type(exc).__name__},
    )


def wake_in(
    db: Session,
    user_id: int,
    changes: Changes,
    *,
    by: Cause | None = None,
    echo: bool = False,
) -> set[Key]:
    """Wake each runnable ``automatic`` rule set that ``changes`` concern, but ``by``'s own (the
    caller commits), with the ``filters`` feature only, and keep ``changes`` as the app's own
    (``mailroom.filters.own``) while the accounts have such a rule set or the user a device the
    new-mail push reaches. ``echo``: the index's sync
    found ``changes`` on the server, made earlier: they are not kept, and a rule set ``by`` woke
    already is not woken again. The folders whose rule sets ``by`` did not wake, its chain having
    reached ``MAX_DEPTH``."""
    from mailroom.filters.own import record
    from mailroom.worker.tasks import concerned_by, runnable_rule_sets, wake

    if not changes:
        return set()
    runnable: dict[int, list[Placed]] = defaultdict(list)
    if features_from_env().filters:
        accounts = {account for account, _ in (*changes.arrived, *changes.marked)}
        statement = runnable_rule_sets("automatic").where(
            RuleSet.user_id == user_id, AccountFilterSettings.account_id.in_(sorted(accounts))
        )
        for rule_set, account_id, chosen in db.execute(statement):
            runnable[account_id].append(Placed(rule_set, None if chosen is None else tuple(chosen)))
    if not echo and (runnable or (changes.arrived and has_live_device(db, user_id))):
        # The push tells the app's own arrivals apart too (``mailroom.push.new_mail``).
        record(db, user_id, changes, by=by)
    if not runnable:
        return set()
    woken: set[tuple[int, int, tuple[str, ...] | None]] = set()
    if echo and by is not None and by.run_id is not None:
        woken = {
            (rule_set_id, account_id, None if folder is None else tuple(folder))
            for rule_set_id, account_id, folder in db.execute(
                select(FilterRun.rule_set_id, FilterRun.account_id, FilterRun.folder).where(
                    FilterRun.woken_by == by.run_id
                )
            )
        }
    if by is not None:
        for placed in runnable.values():
            placed[:] = [p for p in placed if p.rule_set.id != by.rule_set_id]
    arrived = changes.arrived.keys() | _handled_labels(db, user_id, changes, runnable.keys())
    found: dict[tuple[int, int, tuple[str, ...] | None], tuple[Placed, bool]] = {}
    stopped: set[Key] = set()

    def concern(key: Key, placed: list[Placed], change: FolderChange) -> None:
        rule_sets = list({p.rule_set.id: p.rule_set for p in placed}.values())
        concerned = {r.id for r in concerned_by(db, user_id, key[0], rule_sets, change)}
        for here in (p for p in placed if p.rule_set.id in concerned):
            place = (here.rule_set.id, key[0], here.chosen)
            mail = found.get(place, (here, False))[1]
            found[place] = (here, mail or change.arrived)
            if by is not None and by.depth >= MAX_DEPTH:
                stopped.add(key)

    for key in arrived:
        account_id, path = key
        concern(key, [p for p in runnable[account_id] if names(path, p.folder)], ARRIVED)
    for key, marked in changes.marked.items():
        account_id, path = key
        here = [p for p in runnable[account_id] if names(path, p.folder)]
        others = [p for p in runnable[account_id] if p not in here]
        if others:
            labels = _gmail_labels(db, user_id, key, marked.uids)
            here += [p for p in others if labels is None or _gmail_label(p.folder) in labels]
        concern(key, here, marked.change)
    # In one order, whoever wakes them: each holds its waiting job.
    for each, (where, mail) in sorted(found.items(), key=_place_order):
        if each not in woken:
            wake(db, where.rule_set, each[1], arrived=mail, by=by, chosen=where.chosen)
    return stopped


@dataclass(frozen=True, slots=True)
class Placed:
    """A rule set where a change was found: on its own folder, or on ``chosen``, one of a rule set
    on chosen folders' folders."""

    rule_set: RuleSet
    chosen: tuple[str, ...] | None

    @property
    def folder(self) -> Sequence[str]:
        return self.rule_set.folder if self.chosen is None else self.chosen


def _place_order(
    item: tuple[tuple[int, int, tuple[str, ...] | None], object],
) -> tuple[int, int, tuple[str, ...]]:
    rule_set_id, account_id, chosen = item[0]
    return (rule_set_id, account_id, chosen or ())


def stop_chain(db: Session, user_id: int, cause: Cause) -> None:
    """Record that the run ``cause`` stopped its chain, its actions concerning rule sets it did
    not wake, and log it, ids only (the caller commits)."""
    if cause.run_id is not None:
        db.execute(update(FilterRun).where(FilterRun.id == cause.run_id).values(chain_stopped=True))
    logger.warning(
        "run_chain_stopped",
        extra={
            "event": "run_chain_stopped",
            "user_id": user_id,
            "rule_set_id": cause.rule_set_id,
            "run_id": cause.run_id,
            "depth": cause.depth,
        },
    )


def _handled_labels(
    db: Session, user_id: int, changes: Changes, accounts: Iterable[int]
) -> set[Key]:
    """The folders of the labels that ``accounts`` keep Handled as, where messages were marked
    Handled: they arrived there."""
    marked = {account for (account, _), each in changes.marked.items() if _HANDLED in each.marked}
    found: set[Key] = set()
    for account_id in marked.intersection(accounts):
        mark = handled_mark(db, user_id, account_id)
        if mark.kind == "label":
            found.add((account_id, mark.name))
    return found


def _gmail_label(folder: Sequence[str]) -> str:
    """The label that puts a message in the Gmail folder ``folder`` (INBOX, or a label's own)."""
    path = "/".join(folder)
    return _INBOX_LABEL if path == "INBOX" else path


def _gmail_labels(db: Session, user_id: int, key: Key, uids: Iterable[int]) -> set[str] | None:
    """The labels a mark on ``uids`` of the folder ``key`` reached on a Gmail account, where a
    message is in the folder of each label it carries: on All Mail (or Spam or Trash, rows of
    their own once indexed), those its rows carry on the index; None, any label, for another
    folder, whose UIDs the index cannot place, and for every message of one (no ``uids``).
    Nothing off Gmail, where the index has a row for INBOX (on Gmail it has rows for All Mail,
    Spam and Trash only: ``mailroom.mail.index.settings``)."""
    folder, message = MailIndexFolder, MailIndexMessage
    indexed = db.execute(
        select(folder.path, folder.enabled).where(
            folder.user_id == user_id, folder.account_id == key[0]
        )
    ).all()
    if not indexed or any(path == "INBOX" for path, _ in indexed):
        return set()
    all_mail = {path for path, enabled in indexed if enabled}
    uids = sorted(uids)
    if key[1] not in all_mail or not uids:
        return None
    listed = bindparam("uids", uids, type_=ARRAY(BigInteger))
    query = (
        select(func.unnest(message.labels))
        .join(folder, folder.id == message.folder_id)
        .where(
            folder.user_id == user_id,
            folder.account_id == key[0],
            folder.path == key[1],
            message.gm_msgid.is_not(None),
            message.uid == any_(listed),
        )
        .distinct()
    )
    return set(db.scalars(query))
