"""Triage signals: each message the user's own triage acted on, noted with what a filter could
match it on (``TriageSignal``), from the audit items of their organize calls
(``mailroom.audit.AuditTrail``).

Noted: a move within the account (``move``, ``bulk_move``, ``archive``), a trash (``trash``,
``bulk_trash``), a report of spam (``junk``), and a flag change setting the star or Handled
(``flag``, ``bulk_flag``); only an item that went through (``ok``) with a From address. Never a
mark read (opening a message marks it read through the same call), never a filter's, never a move
to another account. An agent's only while the user allows it (``learn_from_agents``); nothing while
the user's ``learn_from_triage`` is off.

Taken back: a move of a message to the folder a signal of the last day took it from (Undo, or the
user moving it back), and an unstar or a Handled cleared, mark the signal ``undone`` instead of
noting a new one.

Like the audit trail, noting never fails the call: a database error is logged
(``triage_signal_failed``, counts and the error's type) and the signals are lost.
"""

from __future__ import annotations

import contextlib
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final, Literal

from sqlalchemy import delete, func, insert, select, tuple_, union, update

from mailroom.config.instance_settings import instance_settings
from mailroom.models import FilterSuggestion, MailIndexMessage, RuleSet, TriageSignal, User

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from sqlalchemy.orm import Session, sessionmaker

    from mailroom_core.mail import AuditItem

logger = logging.getLogger(__name__)

MOVES: Final = frozenset({"move", "bulk_move", "archive"})
TRASHES: Final = frozenset({"trash", "bulk_trash"})
FLAGS: Final = frozenset({"flag", "bulk_flag"})
LEARNED: Final = MOVES | TRASHES | FLAGS | {"junk"}
"""The audit actions a signal is noted from."""
TAKEN_BACK_WITHIN: Final = timedelta(days=1)
"""How soon a move back to where a signal took the message from takes the signal back."""
MARKS_TAKEN_BACK_WITHIN: Final = timedelta(days=30)
"""How soon clearing a star or Handled takes back the signal that set it."""


type SignalAction = Literal["move", "trash", "junk", "star", "handled"]
type Mark = Literal["star", "handled"]
type _Done = tuple[SignalAction, str | None]
"""An action noted, with a move's destination."""


@dataclass(frozen=True, slots=True)
class _Note:
    account_id: int
    folder: str
    action: SignalAction
    destination: str | None
    sender: str
    message_id: str | None


@dataclass(frozen=True, slots=True)
class _TakeBack:
    account_id: int
    message_id: str
    folder: str | None
    """A move's destination: the signal that took the message from there is taken back."""
    action: Mark | None
    """A mark cleared: the signal that set it is taken back."""


def _address(item: AuditItem) -> str | None:
    sender = (item.sender or "").strip().lower()
    return sender if "@" in sender.strip("@") else None


def _of(action: str, item: AuditItem) -> tuple[list[_Done], list[_TakeBack]]:
    """What ``item`` of an ``action`` call notes (each action, with a move's destination), and
    what it takes back."""
    done: list[_Done] = []
    backs: list[_TakeBack] = []
    if action in MOVES:
        if item.destination is not None and not item.copied:
            if item.message_id:
                backs.append(_TakeBack(item.account, item.message_id, item.destination, None))
            # Into Junk is a spam report; out of it ("not spam") takes the report back, and is a
            # move of its own (a filter's move into Junk taken back, for filter health).
            if item.junk == "spam":
                done.append(("junk", None))
            else:
                done.append(("move", item.destination))
    elif action in TRASHES or action == "junk":
        if not item.copied:
            done.append(("junk" if action == "junk" else "trash", None))
    elif action in FLAGS:
        marks: tuple[tuple[Mark, bool | None], ...] = (
            ("star", item.flagged),
            ("handled", item.handled),
        )
        for mark, value in marks:
            if value is True:
                done.append((mark, None))
            elif value is False and item.message_id:
                backs.append(_TakeBack(item.account, item.message_id, None, mark))
    return done, backs


def _notes_and_backs(
    action: str, items: Iterable[AuditItem]
) -> tuple[list[_Note], list[_TakeBack]]:
    notes: list[_Note] = []
    backs: list[_TakeBack] = []
    for item in items:
        if item.result != "ok" or item.folder is None:
            continue
        done, taken = _of(action, item)
        backs.extend(taken)
        sender = _address(item)
        if sender:
            notes.extend(
                _Note(item.account, item.folder, kind, destination, sender, item.message_id)
                for kind, destination in done
            )
    return notes, backs


def _learns(db: Session, user_id: int, actor: Literal["user", "agent"]) -> bool:
    row = db.execute(
        select(User.learn_from_triage, User.learn_from_agents).where(User.id == user_id)
    ).first()
    if row is None or not row.learn_from_triage:
        return False
    return actor == "user" or bool(row.learn_from_agents)


def _take_back(
    db: Session, user_id: int, backs: Sequence[_TakeBack]
) -> tuple[set[tuple[int, str]], int]:
    """Mark the signals ``backs`` take back undone; the (account, Message-ID) of those a move took
    back, and how many were taken back."""
    moves = {(b.account_id, b.message_id, b.folder) for b in backs if b.folder is not None}
    marks = {(b.account_id, b.message_id, b.action) for b in backs if b.action is not None}
    undone = update(TriageSignal).where(
        TriageSignal.user_id == user_id, TriageSignal.undone.is_(False)
    )
    moved_back: set[tuple[int, str]] = set()
    count = 0
    if moves:
        rows = db.execute(
            undone.where(
                tuple_(TriageSignal.account_id, TriageSignal.message_id, TriageSignal.folder).in_(
                    moves
                ),
                TriageSignal.action.in_(("move", "trash", "junk")),
                TriageSignal.at > func.now() - TAKEN_BACK_WITHIN,
            )
            .values(undone=True)
            .returning(TriageSignal.account_id, TriageSignal.message_id)
        )
        taken = rows.all()
        moved_back = {(account, message) for account, message in taken if message}
        count += len(taken)
    if marks:
        count += db.execute(
            undone.where(
                tuple_(TriageSignal.account_id, TriageSignal.message_id, TriageSignal.action).in_(
                    marks
                ),
                TriageSignal.at > func.now() - MARKS_TAKEN_BACK_WITHIN,
            ).values(undone=True)
        ).rowcount  # type: ignore[attr-defined]
    return moved_back, count


def _list_ids(db: Session, user_id: int, message_ids: Sequence[str]) -> dict[str, str]:
    """The List-Id of each message the mail index holds, by its Message-ID."""
    if not message_ids:
        return {}
    rows = db.execute(
        select(MailIndexMessage.message_id, MailIndexMessage.list_id).where(
            MailIndexMessage.user_id == user_id,
            MailIndexMessage.message_id.in_(message_ids),
            MailIndexMessage.list_id.is_not(None),
        )
    )
    return {message_id: list_id.lower() for message_id, list_id in rows if message_id and list_id}


def _write(
    db: Session,
    user_id: int,
    actor: Literal["user", "agent"],
    notes: Sequence[_Note],
    backs: Sequence[_TakeBack],
) -> int:
    """Note ``notes`` and take back what ``backs`` take back; how many were noted."""
    if not _learns(db, user_id, actor):
        return 0
    moved_back, taken = _take_back(db, user_id, backs)
    kept = [
        note
        for note in notes
        if not (note.action == "move" and (note.account_id, note.message_id) in moved_back)
    ]
    lists = _list_ids(db, user_id, sorted({n.message_id for n in kept if n.message_id}))
    if kept:
        db.execute(
            insert(TriageSignal),
            [
                {
                    "user_id": user_id,
                    "account_id": note.account_id,
                    "folder": note.folder,
                    "action": note.action,
                    "destination": note.destination,
                    "sender": note.sender,
                    "domain": note.sender.rpartition("@")[2],
                    "list_id": lists.get(note.message_id or ""),
                    "message_id": note.message_id,
                    "actor": actor,
                }
                for note in kept
            ],
        )
    if kept or taken:
        _queue(db, user_id)
    db.commit()
    return len(kept)


def _queue(db: Session, user_id: int) -> None:
    """Queue the user's suggestions to be computed again, with the signals' commit."""
    # Late: the worker's tasks read the audit trail, which notes signals through this module.
    from mailroom.worker.tasks import queue_suggest

    queue_suggest(db, user_id)


def note(
    sessions: sessionmaker[Session],
    user_id: int,
    actor: Literal["user", "agent", "filter"],
    action: str,
    items: Sequence[AuditItem],
) -> None:
    """The signals of ``items``, which an ``action`` call by ``actor`` wrote. Never raises."""
    if actor == "filter" or action not in LEARNED:
        return
    notes, backs = _notes_and_backs(action, items)
    if not notes and not backs:
        return
    try:
        with sessions() as db:
            try:
                _write(db, user_id, actor, notes, backs)
            except Exception:
                with contextlib.suppress(Exception):
                    db.rollback()
                raise
    except Exception as exc:
        logger.warning(
            "triage_signal_failed",
            extra={
                "event": "triage_signal_failed",
                "user_id": user_id,
                "signals": len(notes),
                "error": type(exc).__name__,
            },
        )


def forget(db: Session, user_id: int) -> None:
    """*Forget what was learned*: the user's signals and open suggestions go; their dismissals
    stay, as the user's word, and so do the suggestions they accepted."""
    db.execute(delete(TriageSignal).where(TriageSignal.user_id == user_id))
    db.execute(
        delete(FilterSuggestion).where(
            FilterSuggestion.user_id == user_id, FilterSuggestion.status == "open"
        )
    )
    db.commit()


def nightly(db: Session, now: datetime) -> list[int]:
    """Forget every user's signals older than the instance's audit retention (the caller
    commits); the users whose suggestions to compute again: those who learn, with signals, open
    suggestions or an enabled rule set (whose filters' health is looked at)."""
    kept = timedelta(days=instance_settings(db).audit_retention_days)
    db.execute(delete(TriageSignal).where(TriageSignal.at < now - kept))
    active = union(
        select(TriageSignal.user_id),
        select(FilterSuggestion.user_id).where(FilterSuggestion.status == "open"),
        select(RuleSet.user_id).where(RuleSet.enabled.is_(True), RuleSet.kind == "user"),
    ).subquery()
    return list(
        db.scalars(
            select(User.id)
            .where(User.learn_from_triage.is_(True), User.id.in_(select(active.c.user_id)))
            .order_by(User.id)
        )
    )
