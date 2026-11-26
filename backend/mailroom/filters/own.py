"""What Mailroom itself changed in a folder, kept ``OWN_CHANGE_TTL`` (``app.own_change``): the
changes the app's actions and the filter runs woke rule sets for (``mailroom.filters.changes``), so
that the index's sync, finding them on the server, does not take them for another client's
(``wake_found``).

One row per folder a change touched, ids only: the arrivals by UID where COPYUID said, else by
their Message-ID's SHA-256, and how many; the marks set and cleared, by name, on which UIDs (none
for every message, as a folder marked read); whether messages left it. A run's rows carry its id,
its rule set's and its depth; the web's and an agent's carry none. Rows outlive no user (``ON
DELETE CASCADE``) and no account (``mailroom.accounts.app_data``), and expired ones go each minute
(``prune``).

What the sync finds (``Seen``) is told apart against these rows: an arrival is the app's by its UID
there, else by its Message-ID's hash, else as one of the arrivals a row has not had found yet,
which it then uses up (a row that named its arrivals by UID lends none to an arrival of its own
folder); a mark by its name, set or cleared, on its UID or on a row's every message. Gmail's All
Mail looks in its labels' folders too, by Message-ID, count and mark name. The web's and an
agent's changes woke what they concern already, and wake nothing again; a run's wake the rule sets
it concerns at the run's depth, never the run's own, nor one that run woke already
(``wake_in``'s ``echo``), so that a chain stops at ``MAX_DEPTH`` through what IDLE and the turn
see too; anything else wakes at depth 0. Who made each arrival is told the caller too (``Maker``),
for the new-mail push (``mailroom.push.new_mail``).

Specification: ``docs/requirements/filters.md`` (*Automatic rule sets*).
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal

from sqlalchemy import bindparam, delete, insert, select, update

from mailroom.accounts.handled import handled_mark
from mailroom.config.features import features_from_env
from mailroom.filters.changes import Changes, stop_chain, wake_in
from mailroom.filters.transfers import inbox_folded
from mailroom.filters.wake import Cause
from mailroom.models import AccountFilterSettings, OwnChange, RuleSet
from mailroom.push.devices import has_live_device

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence

    from sqlalchemy.orm import Session

    from mailroom_core.mail import HandledMark

OWN_CHANGE_TTL: Final = timedelta(minutes=15)
"""How long a change of the app's own is known for one: the index's sync finds it within seconds
(IDLE) or at the next turn (5 minutes)."""
HANDLED: Final = "handled"
"""``Changes``' name for the Handled mark, whatever the account keeps it as."""
LABEL: Final = "label:"
"""A Gmail label's mark is its name after this."""


def label_folders(labels: Iterable[str]) -> tuple[str, ...]:
    """The folders Gmail's ``labels`` put a message in: INBOX for ``\\Inbox``, a user label's own;
    Gmail's other system labels stand for no folder here."""
    return tuple(
        "INBOX" if label == "\\Inbox" else label
        for label in labels
        if label == "\\Inbox" or not label.startswith("\\")
    )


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
    for key in sorted(changes.arrived.keys() | changes.marked.keys() | changes.left):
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
            "left": key in changes.left,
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


@dataclass(frozen=True, slots=True)
class Seen:
    """A change the index's sync (or the rule folders' check) found on the server."""

    folder: str
    """Where, as the server names it."""
    uid: int | None = None
    """The message's UID there; None when unknown."""
    arrived: bool = False
    message_id: str | None = None
    marks: Mapping[str, bool] = field(default_factory=dict)
    """Marks set (True) or cleared on it, as ``Changes`` names them: a flag or keyword as the
    server has it, ``handled`` for the Handled label."""
    labels: tuple[str, ...] = ()
    """On Gmail's All Mail, the folders of the message's labels: it arrived there too, and what
    the app did there may explain it."""
    some_mark: bool = False
    """A mark of some kind changed in the folder; the app's changes there since ``since`` explain
    it."""
    since: datetime | None = None


@dataclass(slots=True)
class _Row:
    row: OwnChange
    pending: int
    """Its arrivals not found yet, as this sync uses them up."""

    @property
    def owner(self) -> Cause | None:
        row = self.row
        if row.depth is None or row.rule_set_id is None:
            return None
        return Cause(row.run_id, row.rule_set_id, row.depth)


_OTHERS: Final = "others"
"""``wake_found``'s owner of what no row explains."""

type _Owner = Cause | str | None
type Maker = Literal["run", "app", "others"]
"""Who made an arrival the sync found: a filter run, the web or an agent (``app``), or none of the
app's (``others``: the mail server's delivery or sorting, another client)."""


def wake_found(
    db: Session, user_id: int, account_id: int, uid_validity: int, found: Sequence[Seen]
) -> list[Maker]:
    """Wake the rule sets that ``found``, in folders of the account (of UIDVALIDITY
    ``uid_validity`` where ``Seen.uid`` is given), concerns, but what the app did itself, as this
    module says (the caller commits); who made each of ``found``'s arrivals (``others`` for one
    that is no arrival). Without the ``filters`` feature or a runnable ``automatic`` rule set on
    the account nothing is woken, and the makers are told only while the user has a device the
    new-mail push reaches (``wake_in`` then keeps the app's changes); else every arrival is
    ``others``."""
    from mailroom.worker.tasks import runnable_rule_sets

    if not found:
        return []
    any_rule_set = runnable_rule_sets("automatic").where(
        RuleSet.user_id == user_id, AccountFilterSettings.account_id == account_id
    )
    runnable = features_from_env().filters and db.execute(any_rule_set.limit(1)).first() is not None
    if not runnable and not has_live_device(db, user_id):
        return [_OTHERS] * len(found)
    folders = {inbox_folded(each.folder) for each in found}
    folders.update(inbox_folded(label) for each in found for label in each.labels)
    rows: dict[str, list[_Row]] = defaultdict(list)
    for row in db.scalars(
        select(OwnChange)
        .where(
            OwnChange.user_id == user_id,
            OwnChange.account_id == account_id,
            OwnChange.folder.in_(sorted(folders)),
            OwnChange.expires_at > datetime.now(UTC),
        )
        .order_by(OwnChange.id)
    ):
        rows[row.folder].append(_Row(row, row.arrivals))
    handled = handled_mark(db, user_id, account_id)
    told: dict[_Owner, Changes] = defaultdict(Changes)
    makers = [_maker(_tell(seen, rows, handled, uid_validity, account_id, told)) for seen in found]
    used = [
        {"at": each.row.id, "remaining": each.pending}
        for kept in rows.values()
        for each in kept
        if each.pending != each.row.arrivals
    ]
    if used:
        statement = (
            update(OwnChange)
            .where(OwnChange.id == bindparam("at"))
            .values(arrivals=bindparam("remaining"))
        )
        db.connection().execute(statement, used)
    for owner, changes in told.items() if runnable else ():
        if owner == _OTHERS:
            wake_in(db, user_id, changes, echo=True)
        elif isinstance(owner, Cause) and wake_in(db, user_id, changes, by=owner, echo=True):
            stop_chain(db, user_id, owner)
    return makers


def _maker(owner: _Owner) -> Maker:
    if isinstance(owner, Cause):
        return "run"
    return "app" if owner is None else _OTHERS


def _tell(
    seen: Seen,
    rows: Mapping[str, list[_Row]],
    handled: HandledMark,
    uid_validity: int,
    account_id: int,
    told: dict[_Owner, Changes],
) -> _Owner:
    """Add ``seen`` to ``told``, under who made it; who made its arrival (``_OTHERS`` for no
    arrival)."""
    here = rows.get(inbox_folded(seen.folder), [])
    elsewhere = [each for label in seen.labels for each in rows.get(inbox_folded(label), [])]
    # Without its UID there, the folder's rows explain it as the labels' do.
    direct, elsewhere = ([], [*here, *elsewhere]) if seen.uid is None else (here, elsewhere)
    arrival: _Owner = _OTHERS
    if seen.arrived:
        owner = arrival = _arrival_owner(seen, direct, elsewhere, uid_validity)
        changes = told[owner]
        changes.arrive(account_id, seen.folder)
        for label in seen.labels:
            changes.arrive(account_id, label)
    for name, wanted in seen.marks.items():
        kept = mark_name(name, handled)
        owner = _mark_owner(seen.uid, kept, wanted, direct, elsewhere)
        told[owner].mark(
            account_id, seen.folder, {name: wanted}, () if seen.uid is None else [seen.uid]
        )
    if seen.some_mark:
        since = seen.since or datetime.min.replace(tzinfo=UTC)
        owners: set[_Owner] = {
            each.owner
            for each in here
            if (each.row.marked or each.row.cleared or each.row.left or _arrived(each.row))
            and each.row.created_at > since
        }
        for owner in owners or {_OTHERS}:
            told[owner].mark_some(account_id, seen.folder)
    return arrival


def _arrived(row: OwnChange) -> bool:
    """Whether the row kept messages arriving: they move the folder's HIGHESTMODSEQ too."""
    return bool(row.arrivals or row.uids or row.message_ids)


def _arrival_owner(
    seen: Seen, direct: Sequence[_Row], elsewhere: Sequence[_Row], uid_validity: int
) -> _Owner:
    """Who made the arrival ``seen``: the row that explains it (using one of its arrivals up)."""
    digest = message_id_hash(seen.message_id)
    for each in direct:
        row = each.row
        if seen.uid is not None and row.uid_validity == uid_validity and seen.uid in row.uids:
            return _use(each)
    for each in (*direct, *elsewhere):
        if digest is not None and digest in each.row.message_ids:
            return _use(each)
    for each in direct:
        if each.pending and each.row.uid_validity is None and _countable(each, digest):
            return _use(each)
    for each in elsewhere:
        if each.pending and _countable(each, digest):
            return _use(each)
    return _OTHERS


def _countable(each: _Row, digest: str | None) -> bool:
    """Whether an arrival of Message-ID hash ``digest`` may be one of the row's counted ones: not
    when the row named its own by Message-ID and this one has one."""
    return digest is None or not each.row.message_ids


def _use(each: _Row) -> _Owner:
    each.pending = max(each.pending - 1, 0)
    return each.owner


def _mark_owner(
    uid: int | None,
    name: str,
    wanted: bool,
    direct: Sequence[_Row],
    elsewhere: Sequence[_Row],
) -> _Owner:
    """Who set (``wanted``) or cleared the mark ``name`` on the message ``uid``."""
    for each in direct:
        row = each.row
        if name in (row.marked if wanted else row.cleared) and (
            row.marked_uids is None or (uid is not None and uid in row.marked_uids)
        ):
            return each.owner
    for each in elsewhere:
        if name in (each.row.marked if wanted else each.row.cleared):
            return each.owner
    return _OTHERS
