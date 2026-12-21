"""New mail pushed to the user's devices (``docs/requirements/mail-client.md``, *Push
notifications*): recorded as candidates where the index's sync finds it, settled once the filter
runs it waits for have ended, checked again, then pushed.

**Candidates** (``app.push_candidate``, ``record_arrivals``): the new mail a sync batch stores, in
the transaction that stores it and never failing it, while the user has a device whose session is
live; or that the rule folders' check finds in a chosen folder off the index
(``mailroom.worker.rule_folders``). Not mail already read, older than ``MAX_AGE`` (its arrival time
on the server, else its Date: mail imported or moved from elsewhere), brought back from snooze or
copied by a filter from another account (the ledger's), moved there by the web or an agent
(``mailroom.filters.own``'s ``app``), nor found already (by its Message-ID's hash, on Gmail its
``X-GM-MSGID``, within the day). Mail in a folder the user's notifications do not cover is kept only
while a filter run may still move it. A first sync or a rebuild finds no new mail. On Gmail, All
Mail's messages stand in the folders of their labels (INBOX for ``\\Inbox``). A snoozed message
brought back is a candidate of its own (``record_returned``).

**Settling**: a candidate waits for the runs on the account not started yet when it was found, of
the rule sets on its folder (those its arrival woke, or one already waiting), and for those they
wake in turn (``woken_by``, or a mark's ``wake_rule_set`` still waiting), to the end of the chain,
and for a run still open on a folder the chain changed that took no ``woken_by`` from it (one a
deeper chain had waiting: ``_joined``, added to its runs): ``MAX_WAIT`` at most. The worker's
``settle_new_mail`` settles an account's, behind the syncs the runs queued (the mailbox's lock):
queued at once for a candidate that waits for nothing, after each run (``after_run``), and
``SETTLE_FALLBACK`` after candidates are recorded and after each settle that finds some, queued with
its first commit, so that no way a run ends, and no settle failing, loses one; one still waiting
``STALE`` after it was found is done without a push.

**At send** it is looked for where it was, else where a run moved it: on its account's index by
arrival time and Message-ID's hash (on Gmail by ``X-GM-MSGID``), else where it was found when the
index keeps no such folder, and among the UIDs the runs moved into a chosen folder off the index
(``MAX_FOLLOW`` at most, one fetch per folder), whose sender, subject and preview the candidate
then keeps for its push. Pushed once, from where it is, if the user's notifications cover that
folder (``mailroom.mail.notifications``), it is still unread and its conversation is not muted: up
to ``SHOWN`` per folder, newest first, then one ``N new messages`` for them all, as the web's
desktop notifications do. The push jobs name the messages by ref (``mailroom.push.messages``):
their payload is read from the index when they run.

Candidates are ids only (but for that sender, subject and preview) and go a day after they were
found (``prune``), or with their account or user. Nothing of the mail reaches a log.
"""

from __future__ import annotations

import hashlib
import logging
from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Final
from urllib.parse import quote, urlencode

from sqlalchemy import and_, delete, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert

from mailroom.accounts.store import AccountNotFound, load_accounts, user_store
from mailroom.auth.users import notification_actions_of
from mailroom.filters.changes import names
from mailroom.filters.own import label_folders, message_id_hash
from mailroom.filters.transfers import inbox_folded, ledger_uids
from mailroom.mail.connections import PasswordMissing, unusable
from mailroom.mail.index.writes import labelled_folders
from mailroom.mail.notifications import folders_by_account
from mailroom.models import (
    FilterRun,
    MailIndexFolder,
    MailIndexMessage,
    MutedThread,
    OwnChange,
    PushCandidate,
    RuleSet,
)
from mailroom.push.devices import has_live_device
from mailroom.push.payload import MAX_TAG, MAX_URL, PushPayload
from mailroom.worker.app import PROCRASTINATE_SCHEMA
from mailroom_core import mail as core
from mailroom_core.mail import MailError, indexed_messages

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping, Sequence

    from procrastinate.types import JSONDict, JSONValue
    from sqlalchemy import Row
    from sqlalchemy.orm import Session

    from mailroom.filters.own import Maker
    from mailroom.worker.context import Mailboxes
    from mailroom_core.config import AccountConfig
    from mailroom_core.mail import IndexedMessage
    from mailroom_core.render import Address

logger = logging.getLogger(__name__)

MAX_AGE: Final = timedelta(hours=24)
"""Mail that arrived on its server longer ago than this is no new mail."""
SETTLE_FALLBACK: Final = timedelta(minutes=2)
"""How long after candidates are recorded their account is settled again, whatever the runs did."""
MAX_WAIT: Final = timedelta(minutes=10)
"""A candidate is settled this long after it was found even with a run still open."""
STALE: Final = MAX_WAIT + 3 * SETTLE_FALLBACK
"""A candidate still waiting this long after it was found (the settles meanwhile failed) is done
without a push: a push would tell of old mail as new."""
KEPT: Final = timedelta(days=1)
"""How long a candidate is kept: the same message found again within it is not pushed again."""
SHOWN: Final = 3
"""Messages of one folder pushed one by one; past them, one push says how many came."""
MAX_FOLLOW: Final = 20
"""UIDs fetched at most, per candidate, to find it in a folder off the index a run moved it to."""
TEXT_KEPT: Final = 120
"""Characters of a sender's name or address or a subject a push's ``data`` carries at most."""
TEXT_STORED: Final = 500
"""Characters of a sender's name or address or a subject kept on a candidate found off the index
at most, for its push's title and body."""
PREVIEW_KEPT: Final = 200
"""Characters of a message's preview (the index's snippet) a push's ``data`` carries at most."""
NEW_MAIL_KINDS: Final = frozenset({"new_mail", "new_mail_summary"})
_SEEN: Final = "\\Seen"
_WAITING: Final = "waiting"
_DONE: Final = "done"
_OTHERS: Final = "others"

type Fetch = Callable[[int, str, Sequence[int], int], Sequence[IndexedMessage]]
"""Fetch the index's view of UIDs of an account's folder under a UIDVALIDITY; none when it
cannot."""


def record_failed(user_id: int, account_id: int, error: Exception) -> None:
    """Log that new mail could not be recorded for the push."""
    # Its text may quote anything, mail included: the log names its type only.
    logger.warning(
        "push_candidates_failed",
        extra={
            "event": "push_candidates_failed",
            "user_id": user_id,
            "account_id": account_id,
            "error": type(error).__name__,
        },
    )


def _folders(path: str, gmail_labels: Iterable[str] | None) -> tuple[str, ...]:
    """The folders a message of ``path`` stands in; on Gmail (``gmail_labels`` given) its
    labels'."""
    if gmail_labels is not None:
        return label_folders(gmail_labels)
    return (inbox_folded(path),)


def _covered(chosen: Iterable[str], folder: str) -> bool:
    return any(inbox_folded(each) == inbox_folded(folder) for each in chosen)


def _open_runs(db: Session, user_id: int, account_id: int) -> list[tuple[int, list[str]]]:
    """The runs on the account not started yet, each with its rule set's folder."""
    query = (
        select(FilterRun.id, func.coalesce(FilterRun.folder, RuleSet.folder))
        .join(RuleSet, RuleSet.id == FilterRun.rule_set_id)
        .where(
            RuleSet.user_id == user_id,
            FilterRun.account_id == account_id,
            FilterRun.started_at.is_(None),
            FilterRun.finished_at.is_(None),
            FilterRun.dry_run.is_(False),
        )
    )
    return [(run_id, list(folder)) for run_id, folder in db.execute(query)]


def _known(
    db: Session, user_id: int, account_id: int, digest: str | None, gm_msgid: int | None
) -> bool:
    """Whether the account's message of Message-ID hash ``digest`` (Gmail id ``gm_msgid``) is a
    candidate already."""
    if gm_msgid is not None:
        found = PushCandidate.gm_msgid == gm_msgid
    elif digest is not None:
        found = PushCandidate.message_id_hash == digest
    else:
        return False
    query = select(PushCandidate.id).where(
        PushCandidate.user_id == user_id, PushCandidate.account_id == account_id, found
    )
    return db.scalar(query.limit(1)) is not None


def record_arrivals(
    db: Session,
    user_id: int,
    account_id: int,
    path: str,
    uid_validity: int,
    fresh: Sequence[IndexedMessage],
    makers: Mapping[int, Maker],
    *,
    now: datetime,
) -> int:
    """Record the new mail ``fresh`` a sync stored in ``path`` of the account under
    ``uid_validity``, at ``now``, that may be pushed (``makers``: who made each, by its UID,
    ``others`` where not given), and queue its settling (the caller commits); how many."""
    if not fresh or not has_live_device(db, user_id):
        return 0
    returned = ledger_uids(db, user_id, account_id, path, uid_validity)
    chosen = folders_by_account(db, user_id, [account_id])[account_id]
    runs = _open_runs(db, user_id, account_id)
    taken: set[tuple[str | None, int | None]] = set()
    rows: list[dict[str, object]] = []
    for message in fresh:
        if message.uid in returned or makers.get(message.uid, _OTHERS) == "app":
            continue
        arrived = message.received or message.date
        if _SEEN in message.flags or (arrived is not None and arrived < now - MAX_AGE):
            continue
        gmail = message.gmail_message_id is not None
        folders = _folders(path, message.gmail_labels if gmail else None)
        awaited = sorted({run_id for run_id, rule in runs for each in folders if names(each, rule)})
        if not awaited and not any(_covered(chosen, each) for each in folders):
            continue
        digest = message_id_hash(message.message_id)
        key = (None, message.gmail_message_id) if gmail else (digest, None)
        if (key in taken and key != (None, None)) or _known(db, user_id, account_id, *key):
            continue
        taken.add(key)
        rows.append(
            {
                "user_id": user_id,
                "account_id": account_id,
                "folder": path,
                "uid_validity": uid_validity,
                "uid": message.uid,
                "message_id_hash": digest,
                "gm_msgid": message.gmail_message_id,
                "received": message.received,
                "awaited": awaited,
            }
        )
    if rows:
        db.execute(insert(PushCandidate).values(rows))
        _queue(db, user_id, account_id, at_once=any(not row["awaited"] for row in rows))
    return len(rows)


def record_returned(
    db: Session, user_id: int, account_id: int, refs: Sequence[str], message_id: str
) -> bool:
    """Record a snoozed message brought back (``refs``: where it is now, the first in its folder),
    of ``message_id``, and queue its settling (the caller commits): pushed as new mail, once,
    whatever its age; whether it was recorded. On the index it is found by its Message-ID (on
    Gmail in All Mail); else at its first ref."""
    if not has_live_device(db, user_id):
        return False
    first = core.parse_ref(refs[0]) if refs else None
    message, folder = MailIndexMessage, MailIndexFolder
    rows = db.execute(
        select(folder.path, folder.uid_validity, message.uid, message.gm_msgid, message.received)
        .join(folder, and_(folder.id == message.folder_id, folder.user_id == message.user_id))
        .where(
            message.user_id == user_id,
            message.message_id == message_id,
            folder.account_id == account_id,
            folder.enabled,
            folder.uid_validity.is_not(None),
        )
        .order_by(message.uid.desc())
    ).all()
    here = [row for row in rows if first is not None and row.path == first.folder]
    hit = next(iter(here or [row for row in rows if row.gm_msgid is not None]), None)
    if hit is not None:
        place = (hit.path, hit.uid_validity, hit.uid, hit.gm_msgid, hit.received)
    elif first is not None:
        place = (first.folder, first.uid_validity, first.uid, None, None)
    else:
        return False
    path, uid_validity, uid, gm_msgid, received = place
    db.execute(
        insert(PushCandidate).values(
            user_id=user_id,
            account_id=account_id,
            folder=path,
            uid_validity=uid_validity,
            uid=uid,
            message_id_hash=message_id_hash(message_id),
            gm_msgid=gm_msgid,
            received=received,
            awaited=[],
        )
    )
    _queue(db, user_id, account_id, at_once=True)
    return True


def _queue(db: Session, user_id: int, account_id: int, *, at_once: bool) -> None:
    from mailroom.worker.tasks import queue_settle, queue_settle_later

    if at_once:
        queue_settle(db, user_id, account_id)
    queue_settle_later(db, user_id, account_id, datetime.now(UTC) + SETTLE_FALLBACK)


def after_run(db: Session, user_id: int) -> None:
    """A run of the user's ended: settle each account with candidates waiting, behind the syncs
    it queued. Commits ``db``; a failure is logged, never fails the run."""
    from mailroom.worker.tasks import queue_settle

    try:
        accounts = db.scalars(
            select(PushCandidate.account_id)
            .where(PushCandidate.user_id == user_id, PushCandidate.state == _WAITING)
            .distinct()
        ).all()
        for account_id in sorted(accounts):
            queue_settle(db, user_id, account_id)
        db.commit()
    except Exception as error:
        db.rollback()
        logger.warning(
            "push_settle_failed",
            extra={
                "event": "push_settle_failed",
                "user_id": user_id,
                "error": type(error).__name__,
            },
        )


def prune(db: Session, now: datetime) -> int:
    """Delete the candidates found ``KEPT`` before ``now`` (the caller commits); how many."""
    gone = db.execute(delete(PushCandidate).where(PushCandidate.arrived_at <= now - KEPT))
    return int(getattr(gone, "rowcount", 0) or 0)


@dataclass(frozen=True, slots=True)
class _Candidate:
    id: int
    account_id: int
    folder: str
    uid_validity: int
    uid: int
    message_id_hash: str | None
    gm_msgid: int | None
    received: datetime | None
    awaited: tuple[int, ...]
    arrived_at: datetime


@dataclass(frozen=True, slots=True)
class _Place:
    """Where a candidate is now, as the index (or a fetch) has it."""

    account_id: int
    ref: str
    folders: tuple[str, ...]
    """The folders it stands in."""
    seen: bool
    received: datetime | None
    thread: frozenset[str]
    """Its Message-ID and the ones it answers."""
    gm_thrid: int | None = None
    text: tuple[str, str, str, str] | None = None
    """Off the index, as fetched: the sender's name and address, the subject and the preview."""


@dataclass(frozen=True, slots=True)
class _Notice:
    account_id: int
    folder: str
    ref: str
    received: datetime | None
    source: int
    """The candidate it is pushed for."""
    candidate: int | None = None
    """The candidate keeping its sender and subject, for a message off the index."""


@dataclass(frozen=True, slots=True)
class _Follow:
    """Where to look for a candidate off the index: UIDs a run moved into a chosen folder."""

    account_id: int
    folder: str
    uid_validity: int
    uids: tuple[int, ...]


def settle(
    db: Session, user_id: int, account_id: int, fetch: Fetch, *, now: datetime | None = None
) -> int:
    """Settle the account's waiting candidates whose runs have ended (or that waited
    ``MAX_WAIT``): push those the module says, and mark them done; those ``STALE`` are done
    without a push. The fallback is queued again with the first commit whenever some wait, so that
    a settle failing past it is tried again. Commits ``db``, and holds no transaction open while
    ``fetch`` works; how many messages were pushed."""
    from mailroom.worker.tasks import queue_settle_later

    now = now or datetime.now(UTC)
    rows = db.scalars(
        select(PushCandidate)
        .where(
            PushCandidate.user_id == user_id,
            PushCandidate.account_id == account_id,
            PushCandidate.state == _WAITING,
        )
        .order_by(PushCandidate.id)
    ).all()
    candidates = [_snapshot(row) for row in rows]
    if candidates:
        queue_settle_later(db, user_id, account_id, datetime.now(UTC) + SETTLE_FALLBACK)
    settled: list[tuple[_Candidate, _Place | None, list[_Follow]]] = []
    stale: list[int] = []
    still = False
    for candidate in candidates:
        if candidate.arrived_at <= now - STALE:
            stale.append(candidate.id)
            continue
        chain, open_runs = _chain(db, candidate.awaited)
        joined = [] if open_runs else _joined(db, user_id, candidate, chain)
        if joined:
            awaited = [*candidate.awaited, *joined]
            db.execute(
                update(PushCandidate)
                .where(PushCandidate.id == candidate.id)
                .values(awaited=awaited)
            )
            open_runs = True
        if open_runs and candidate.arrived_at > now - MAX_WAIT:
            still = True
            continue
        place = _locate(db, user_id, candidate, chain)
        follows = [] if place is not None else _follows(db, user_id, candidate, chain)
        settled.append((candidate, place, follows))
    _done(db, stale, now)
    db.commit()
    places = [
        (candidate, place if place is not None else _fetched(fetch, candidate, follows))
        for candidate, place, follows in settled
    ]
    notices = [
        notice
        for candidate, place in places
        if place is not None and (notice := _notice(db, user_id, place, candidate)) is not None
    ]
    _keep_text(db, places)
    _done(db, [candidate.id for candidate, _, _ in settled], now)
    pushed = _push(db, user_id, notices)
    db.commit()
    if settled or stale:
        logger.info(
            "push_new_mail_settled",
            extra={
                "event": "push_new_mail_settled",
                "user_id": user_id,
                "account_id": account_id,
                "settled": len(settled),
                "stale": len(stale),
                "pushed": pushed,
                "waiting": still,
            },
        )
    return pushed


def _done(db: Session, ids: Sequence[int], now: datetime) -> None:
    if ids:
        db.execute(
            update(PushCandidate)
            .where(PushCandidate.id.in_(list(ids)), PushCandidate.state == _WAITING)
            .values(state=_DONE, settled_at=now)
        )


def _keep_text(db: Session, places: Sequence[tuple[_Candidate, _Place | None]]) -> None:
    """Keep on each candidate found off the index its sender, subject and preview, which its push
    shows."""
    for candidate, place in places:
        if place is None or place.text is None:
            continue
        name, address, subject, preview = place.text
        db.execute(
            update(PushCandidate)
            .where(PushCandidate.id == candidate.id)
            .values(
                sender_name=name[:TEXT_STORED],
                sender_address=address[:TEXT_STORED],
                subject=subject[:TEXT_STORED],
                preview=preview[:PREVIEW_KEPT],
            )
        )


def _snapshot(row: PushCandidate) -> _Candidate:
    return _Candidate(
        row.id,
        row.account_id,
        row.folder,
        row.uid_validity,
        row.uid,
        row.message_id_hash,
        row.gm_msgid,
        row.received,
        tuple(row.awaited),
        row.arrived_at,
    )


def _chain(db: Session, awaited: Sequence[int]) -> tuple[list[int], bool]:
    """The runs ``awaited`` and those they woke, to the end of the chain; whether one of them is
    still open, or a mark's wait one of them asked for still to queue its run."""
    if not awaited:
        return [], False
    chain = select(FilterRun.id).where(FilterRun.id.in_(list(awaited))).cte(recursive=True)
    chain = chain.union(select(FilterRun.id).join(chain, FilterRun.woken_by == chain.c.id))
    runs = db.execute(
        select(FilterRun.id, FilterRun.finished_at).join(chain, FilterRun.id == chain.c.id)
    ).all()
    ids = [run_id for run_id, _ in runs]
    if any(finished is None for _, finished in runs):
        return ids, True
    marks = text(
        f"SELECT EXISTS (SELECT FROM {PROCRASTINATE_SCHEMA}.procrastinate_jobs"
        " WHERE task_name = 'wake_rule_set' AND status IN ('todo', 'doing')"
        " AND (args->>'woken_by')::bigint = ANY(:ids))"
    )
    return ids, bool(ids) and bool(db.scalar(marks, {"ids": ids}))


def _locate(
    db: Session, user_id: int, candidate: _Candidate, chain: Sequence[int] = ()
) -> _Place | None:
    """Where the index has the candidate now: where it was (on Gmail, by its id), else by its
    arrival time and Message-ID's hash in its account's indexed folders (a copy a run put in
    another account is that account's, never pushed for this one). Of several copies there (mail
    sent to oneself leaves one in Sent too), the one in a folder ``chain``'s runs moved mail into,
    else an unread one, else the newest."""
    message, folder = MailIndexMessage, MailIndexFolder
    query = (
        select(message, folder.account_id, folder.path, folder.uid_validity)
        .join(folder, and_(folder.id == message.folder_id, folder.user_id == message.user_id))
        .where(
            message.user_id == user_id,
            folder.account_id == candidate.account_id,
            folder.enabled,
            folder.uid_validity.is_not(None),
        )
    )
    if candidate.gm_msgid is not None:
        hit = db.execute(query.where(message.gm_msgid == candidate.gm_msgid).limit(1)).first()
        return None if hit is None else _indexed_place(*hit)
    hit = db.execute(
        query.where(
            folder.path == candidate.folder,
            folder.uid_validity == candidate.uid_validity,
            message.uid == candidate.uid,
        )
    ).first()
    if hit is not None:
        return _indexed_place(*hit)
    if candidate.message_id_hash is None or candidate.received is None:
        return None
    hits = [
        each
        for each in db.execute(query.where(message.received == candidate.received)).all()
        if message_id_hash(each[0].message_id) == candidate.message_id_hash
    ]
    into = _moved_into(db, user_id, candidate.account_id, chain) if len(hits) > 1 else set()
    hits.sort(key=lambda each: (each[2] not in into, _SEEN in each[0].flags, -each[0].uid))
    return _indexed_place(*hits[0]) if hits else None


def _moved_into(db: Session, user_id: int, account_id: int, chain: Sequence[int]) -> set[str]:
    """The folders of the account that ``chain``'s runs moved mail into."""
    if not chain:
        return set()
    return set(
        db.scalars(
            select(OwnChange.folder).where(
                OwnChange.user_id == user_id,
                OwnChange.account_id == account_id,
                OwnChange.run_id.in_(list(chain)),
                or_(
                    func.cardinality(OwnChange.uids) > 0,
                    func.cardinality(OwnChange.message_ids) > 0,
                    OwnChange.arrivals > 0,
                ),
            )
        )
    )


def _joined(db: Session, user_id: int, candidate: _Candidate, chain: Sequence[int]) -> list[int]:
    """The runs still open on the candidate's account, out of ``chain``, of rule sets on a folder
    one of ``chain``'s runs changed: a run already waiting there from a deeper chain takes no
    ``woken_by`` from the wake those changes made, yet may still move the candidate."""
    if not chain:
        return []
    touched = set(
        db.scalars(
            select(OwnChange.folder).where(
                OwnChange.user_id == user_id,
                OwnChange.account_id == candidate.account_id,
                OwnChange.run_id.in_(list(chain)),
            )
        )
    )
    if not touched:
        return []
    runs = db.execute(
        select(FilterRun.id, func.coalesce(FilterRun.folder, RuleSet.folder))
        .join(RuleSet, RuleSet.id == FilterRun.rule_set_id)
        .where(
            RuleSet.user_id == user_id,
            FilterRun.account_id == candidate.account_id,
            FilterRun.finished_at.is_(None),
            FilterRun.dry_run.is_(False),
            FilterRun.id.not_in(list(chain)),
        )
    ).all()
    return sorted(
        run_id for run_id, rule in runs if any(names(each, list(rule)) for each in touched)
    )


def _indexed_place(
    row: MailIndexMessage, account_id: int, path: str, uid_validity: int | None
) -> _Place:
    assert uid_validity is not None
    gmail = row.gm_msgid is not None
    ref = core.format_ref(core.MessageRef(account_id, path, uid_validity, row.uid))
    return _Place(
        account_id=account_id,
        ref=ref,
        folders=_folders(path, row.labels if gmail else None),
        seen=_SEEN in row.flags,
        received=row.received,
        thread=_thread(row.message_id, row.in_reply_to, row.references_root),
        gm_thrid=row.gm_thrid,
    )


def _thread(*ids: str | None) -> frozenset[str]:
    return frozenset(each for each in ids if each)


def _follows(
    db: Session, user_id: int, candidate: _Candidate, chain: Sequence[int]
) -> list[_Follow]:
    """Where to look off the index for a candidate the index does not have: where it was found,
    when the index keeps no such folder (one the rule folders' check watches for the push), then
    the UIDs the runs of ``chain`` moved into folders off the index that the user's notifications
    cover, the newest first, ``MAX_FOLLOW`` in all. Neither on an account whose folders the index
    reads from Gmail's All Mail."""
    accounts = {candidate.account_id}
    moved: Sequence[Row[int, str, int | None, list[int]]] = []
    if chain:
        moved = db.execute(
            select(OwnChange.account_id, OwnChange.folder, OwnChange.uid_validity, OwnChange.uids)
            .where(
                OwnChange.user_id == user_id,
                OwnChange.run_id.in_(list(chain)),
                OwnChange.uid_validity.is_not(None),
            )
            .order_by(OwnChange.id)
        ).all()
        accounts |= {row.account_id for row in moved}
    indexed = db.execute(
        select(MailIndexFolder.account_id, MailIndexFolder.path).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id.in_(sorted(accounts)),
            MailIndexFolder.enabled,
        )
    ).all()
    on_index = {(account, inbox_folded(path)) for account, path in indexed}
    gmail = {row.account_id for row in labelled_folders(db, user_id, sorted(accounts))}
    chosen = folders_by_account(db, user_id, sorted(accounts))
    follows: list[_Follow] = []
    left = MAX_FOLLOW
    own = (candidate.account_id, inbox_folded(candidate.folder))
    if own not in on_index and candidate.account_id not in gmail:
        uid = (candidate.uid,)
        follows.append(_Follow(candidate.account_id, candidate.folder, candidate.uid_validity, uid))
        left -= 1
    for row in moved:
        key = (row.account_id, inbox_folded(row.folder))
        if key in on_index or row.account_id in gmail or not row.uids or left <= 0:
            continue
        if not _covered(chosen[row.account_id], row.folder):
            continue
        uids = tuple(sorted(row.uids, reverse=True)[:left])
        left -= len(uids)
        assert row.uid_validity is not None
        follows.append(_Follow(row.account_id, row.folder, row.uid_validity, uids))
    return follows


def _fetched(fetch: Fetch, candidate: _Candidate, follows: Sequence[_Follow]) -> _Place | None:
    """The candidate among the UIDs ``follows`` names: where it was found by its UID, else by its
    Message-ID's hash."""
    for follow in follows:
        own = (follow.account_id, follow.folder, follow.uid_validity) == (
            candidate.account_id,
            candidate.folder,
            candidate.uid_validity,
        )
        for each in fetch(follow.account_id, follow.folder, follow.uids, follow.uid_validity):
            found = (own and each.uid == candidate.uid) or (
                candidate.message_id_hash is not None
                and message_id_hash(each.message_id) == candidate.message_id_hash
            )
            if found:
                return _Place(
                    account_id=follow.account_id,
                    ref=core.format_ref(each.message_ref),
                    folders=(inbox_folded(follow.folder),),
                    seen=_SEEN in each.flags,
                    received=each.received,
                    thread=_thread(each.message_id, each.in_reply_to, each.references_root),
                    gm_thrid=each.gmail_thread_id,
                    text=(*_sender_of(each.sender), each.subject, each.snippet or ""),
                )
    return None


def _notice(db: Session, user_id: int, place: _Place, candidate: _Candidate) -> _Notice | None:
    """What to push of the message at ``place``: from the first of its folders the user's
    notifications cover; nothing for one read, or of a muted conversation."""
    if place.seen:
        return None
    chosen = folders_by_account(db, user_id, [place.account_id])[place.account_id]
    shown = next((each for each in place.folders if _covered(chosen, each)), None)
    if shown is None or _muted(db, user_id, place):
        return None
    kept = candidate.id if place.text is not None else None
    return _Notice(place.account_id, shown, place.ref, place.received, candidate.id, kept)


def _muted(db: Session, user_id: int, place: _Place) -> bool:
    """Whether the message's conversation is muted on its account: by a Message-ID it carries or
    answers, or its Gmail thread."""
    threads = db.execute(
        select(MutedThread.message_ids, MutedThread.gm_thrid).where(
            MutedThread.user_id == user_id, MutedThread.account_id == place.account_id
        )
    ).all()
    return any(
        (place.gm_thrid is not None and gm_thrid == place.gm_thrid)
        or not place.thread.isdisjoint(message_ids)
        for message_ids, gm_thrid in threads
    )


def _push(db: Session, user_id: int, notices: Sequence[_Notice]) -> int:
    """Queue the pushes of ``notices`` (the caller commits): per folder, the newest ``SHOWN`` one
    by one, each candidate keeping the ref and folder it is pushed as (``mailroom.push.cleared``,
    checked once this commits, for a change the index made while settling read it), then how many
    came when there were more; how many messages."""
    from mailroom.worker.tasks import defer_push, queue_clear_pushed

    folders: dict[tuple[int, str], dict[str, _Notice]] = defaultdict(dict)
    for notice in notices:
        folders[notice.account_id, notice.folder].setdefault(notice.ref, notice)
    oldest = datetime.min.replace(tzinfo=UTC)
    for (account_id, folder), found in sorted(folders.items()):
        newest = sorted(found.values(), key=lambda n: (n.received or oldest, n.ref), reverse=True)
        for notice in newest[:SHOWN]:
            push: JSONDict = {"kind": "new_mail", "ref": notice.ref, "folder": folder}
            if notice.candidate is not None:
                push["candidate"] = notice.candidate
            defer_push(db, user_id=user_id, push=push)
            db.execute(
                update(PushCandidate)
                .where(PushCandidate.id == notice.source)
                .values(pushed_ref=notice.ref, pushed_folder=folder)
            )
        if newest:
            queue_clear_pushed(db, user_id, account_id)
        if len(newest) > SHOWN:
            summary: JSONDict = {
                "kind": "new_mail_summary",
                "account": account_id,
                "folder": folder,
                "count": len(newest),
            }
            defer_push(db, user_id=user_id, push=summary)
    return sum(len(found) for found in folders.values())


def _cleared(db: Session, user_id: int, text_ref: str) -> bool:
    """Whether the message pushed as ``text_ref`` was cleared already (``mailroom.push.cleared``):
    marked Handled, say, before its push went."""
    found = db.scalar(
        select(PushCandidate.id)
        .where(
            PushCandidate.user_id == user_id,
            PushCandidate.pushed_ref == text_ref,
            PushCandidate.cleared_at.is_not(None),
        )
        .limit(1)
    )
    return found is not None


def imap_fetch(mailboxes: Mailboxes, user_id: int) -> Fetch:
    """``Fetch`` on the user's connections from the worker's pool, under EXAMINE; nothing from an
    account that cannot log in, or whose server fails."""

    def fetch(
        account_id: int, folder: str, uids: Sequence[int], uid_validity: int
    ) -> Sequence[IndexedMessage]:
        store = user_store(mailboxes.engine, user_id)
        try:
            if unusable(store, mailboxes.subkey, account_id) is not None:
                return []
            with mailboxes.lease(user_id, load_accounts(store).revision) as connections:
                return indexed_messages(
                    connections, account_id, folder, uids, uid_validity=uid_validity
                )
        except (AccountNotFound, MailError, PasswordMissing) as error:
            logger.info(
                "push_follow_failed",
                extra={
                    "event": "push_follow_failed",
                    "user_id": user_id,
                    "account_id": account_id,
                    "error": error.code if isinstance(error, MailError) else type(error).__name__,
                },
            )
            return []

    return fetch


def payload_of(db: Session, user_id: int, push: Mapping[str, JSONValue]) -> PushPayload | None:
    """The payload of a ``new_mail`` push (a message's ``ref`` and the ``folder`` it is shown in),
    read from the index now: None once the message is read or gone from an indexed folder, or
    cleared (``mailroom.push.cleared``); from a
    folder off the index, the sender, subject and preview its candidate kept, if any; with the
    buttons the user chose (``actions``). Or of a
    ``new_mail_summary`` (``account``, ``folder``, ``count``). ``ValueError`` for anything else."""
    kind, folder = push.get("kind"), push.get("folder")
    if not isinstance(folder, str):
        msg = "not a new mail push"
        raise ValueError(msg)
    if kind == "new_mail_summary":
        account_id, count = push.get("account"), push.get("count")
        if not isinstance(account_id, int) or not isinstance(count, int):
            msg = "not a new mail push"
            raise ValueError(msg)
        return PushPayload(
            kind="new_mail_summary",
            title=f"{count} new messages",
            tag=tag_of(f"{account_id}:{folder}"),
            url=_url(account_id, folder),
            data={"account": account_id, "folder": folder, "count": count},
        )
    text_ref = push.get("ref")
    if kind != "new_mail" or not isinstance(text_ref, str):
        msg = "not a new mail push"
        raise ValueError(msg)
    try:
        ref = core.parse_ref(text_ref)
    except MailError:
        msg = "not a new mail push"
        raise ValueError(msg) from None
    if _cleared(db, user_id, text_ref):
        return None
    data: dict[str, JSONValue] = {"account": ref.account, "folder": folder, "ref": text_ref}
    title = body = ""
    index_folder = db.scalar(
        select(MailIndexFolder).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id == ref.account,
            MailIndexFolder.path == ref.folder,
            MailIndexFolder.enabled,
        )
    )
    if index_folder is not None:
        if index_folder.uid_validity != ref.uid_validity:
            return None
        row = db.scalar(
            select(MailIndexMessage).where(
                MailIndexMessage.folder_id == index_folder.id,
                MailIndexMessage.user_id == user_id,
                MailIndexMessage.uid == ref.uid,
            )
        )
        if row is None or _SEEN in row.flags:
            return None
        name, address, subject, preview = (*_sender(row.sender), row.subject, row.snippet or "")
    else:
        name, address, subject, preview = _kept_text(db, user_id, push.get("candidate"))
    if name or address or subject:
        title, body = name or address, subject
        data |= {
            "sender": name[:TEXT_KEPT],
            "address": address[:TEXT_KEPT],
            "subject": subject[:TEXT_KEPT],
        }
    if preview:
        data["preview"] = preview[:PREVIEW_KEPT]
    data["actions"] = list(notification_actions_of(db, user_id))
    return PushPayload(
        kind="new_mail",
        title=title,
        body=body,
        tag=tag_of(text_ref),
        url=_url(ref.account, folder, text_ref),
        data=data,
    )


def naming_account(payload: PushPayload, accounts: Sequence[AccountConfig]) -> PushPayload:
    """A new mail ``payload`` with its account's name (its login when unnamed) and colour in
    ``data`` (``account_name``, ``account_colour``), for a user of several ``accounts``; as it is
    with a single one, which needs no telling apart, or once the account is gone."""
    account = next((each for each in accounts if each.id == payload.data.get("account")), None)
    if account is None or len(accounts) < 2:
        return payload
    name = (account.name or account.login)[:TEXT_KEPT]
    data = {**payload.data, "account_name": name, "account_colour": account.colour}
    return replace(payload, data=data)


def _kept_text(db: Session, user_id: int, candidate: JSONValue) -> tuple[str, str, str, str]:
    """The sender, subject and preview a candidate found off the index keeps; empty once it is
    gone."""
    if not isinstance(candidate, int):
        return "", "", "", ""
    kept = PushCandidate
    row = db.execute(
        select(kept.sender_name, kept.sender_address, kept.subject, kept.preview).where(
            kept.id == candidate, kept.user_id == user_id
        )
    ).first()
    if row is None:
        return "", "", "", ""
    return (
        row.sender_name or "",
        row.sender_address or "",
        row.subject or "",
        row.preview or "",
    )


def _sender_of(people: Sequence[Address]) -> tuple[str, str]:
    """The first sender's name and address as fetched, each empty when it has none."""
    for person in people:
        if person.name or person.address:
            return person.name or "", person.address or ""
    return "", ""


def _sender(people: Sequence[Mapping[str, object]]) -> tuple[str, str]:
    """The first sender's name and address, each empty when it has none."""
    for person in people:
        name, address = person.get("name"), person.get("address")
        if name or address:
            return (str(name) if name else "", str(address) if address else "")
    return "", ""


def tag_of(key: str) -> str:
    """The notification's tag: the web's own for the same message or folder (``mailroom:`` and
    it), a hash of it when that is too long."""
    tag = f"mailroom:{key}"
    if len(tag) <= MAX_TAG:
        return tag
    return "mailroom:" + hashlib.sha256(key.encode()).hexdigest()[:48]


def _url(account_id: int, folder: str, ref: str | None = None) -> str:
    """The web's page of the folder, the message open on it: what it fits of that."""
    query = {"account": str(account_id), "folder": folder}
    for asked in ({**query, "message": ref} if ref else query, query):
        url = "/mail?" + urlencode(asked, quote_via=quote)
        if len(url) <= MAX_URL:
            return url
    return f"/mail?account={account_id}"
