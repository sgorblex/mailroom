"""What Mailroom itself changed in a folder, kept ``OWN_CHANGE_TTL`` (``app.own_change``): the
changes the app's actions and the filter runs woke rule sets for (``mailroom.filters.changes``), so
that the index's sync, finding them on the server, does not take them for another client's.

One row per folder a change touched, ids only: the arrivals by UID where COPYUID said, else by
their Message-ID's SHA-256, and how many; the marks set and cleared, by name, on which UIDs (none
for every message, as a folder marked read). A run's rows carry its id, its rule set's and its
depth; the web's and an agent's carry none. Rows outlive no user (``ON DELETE CASCADE``) and no
account (``mailroom.accounts.app_data``), and expired ones go each minute (``prune``).

Specification: ``docs/requirements/filters.md`` (*Automatic rule sets*).
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import delete, insert

from mailroom.accounts.handled import handled_mark
from mailroom.models import OwnChange

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import Session

    from mailroom.filters.changes import Changes
    from mailroom.filters.wake import Cause
    from mailroom_core.mail import HandledMark

OWN_CHANGE_TTL: Final = timedelta(minutes=15)
"""How long a change of the app's own is known for one: the index's sync finds it within seconds
(IDLE) or at the next turn (5 minutes)."""
HANDLED: Final = "handled"
"""``Changes``' name for the Handled mark, whatever the account keeps it as."""
LABEL: Final = "label:"
"""A Gmail label's mark is its name after this."""


def message_id_hash(message_id: str | None) -> str | None:
    """The hex SHA-256 of a Message-ID, as the record keeps it; None without one."""
    text = (message_id or "").strip()
    return hashlib.sha256(text.encode()).hexdigest() if text else None


def mark_name(name: str, handled: HandledMark) -> str:
    """A mark's name as the record keeps it: a flag or keyword in lower case, Handled as what the
    account keeps it as (``LABEL`` and the label on Gmail)."""
    if name != HANDLED:
        return name.lower()
    if handled.kind == "star":
        return "\\flagged"
    if handled.kind == "label":
        return LABEL + handled.name
    return handled.name.lower()


def record(db: Session, user_id: int, changes: Changes, *, by: Cause | None) -> None:
    """Keep ``changes`` as the app's own, made by the run ``by`` (None: the web or an agent), in
    ``db``'s transaction: one row per folder."""
    expires = datetime.now(UTC) + OWN_CHANGE_TTL
    cause: dict[str, Any] = {"run_id": None, "rule_set_id": None, "depth": None}
    if by is not None:
        cause = {"run_id": by.run_id, "rule_set_id": by.rule_set_id, "depth": by.depth}
    marks: dict[int, HandledMark] = {}
    rows: list[dict[str, Any]] = []
    for key in sorted(changes.arrived.keys() | changes.marked.keys()):
        account_id, path = key
        row: dict[str, Any] = {
            "user_id": user_id,
            "account_id": account_id,
            "folder": path,
            "arrivals": 0,
            "uid_validity": None,
            "uids": [],
            "message_ids": [],
            "marked": [],
            "cleared": [],
            "marked_uids": None,
        }
        arrived = changes.arrived.get(key)
        if arrived is not None:
            hashes = (message_id_hash(each) for each in arrived.message_ids)
            row |= {
                "arrivals": arrived.count,
                "uid_validity": arrived.uid_validity,
                "uids": sorted(arrived.uids),
                "message_ids": sorted({each for each in hashes if each}),
            }
        marked = changes.marked.get(key)
        if marked is not None:
            if account_id not in marks:
                marks[account_id] = handled_mark(db, user_id, account_id)
            row |= {
                "marked": _names(marked.marked, marks[account_id]),
                "cleared": _names(marked.cleared, marks[account_id]),
                "marked_uids": sorted(marked.uids) or None,
            }
        rows.append(row | cause | {"expires_at": expires})
    if rows:
        db.execute(insert(OwnChange).values(rows))


def _names(names: Iterable[str], handled: HandledMark) -> list[str]:
    return sorted({mark_name(name, handled) for name in names})


def prune(db: Session, now: datetime) -> int:
    """Delete the rows expired at ``now`` (the caller commits); how many."""
    gone = db.execute(delete(OwnChange).where(OwnChange.expires_at <= now))
    return int(getattr(gone, "rowcount", 0) or 0)
