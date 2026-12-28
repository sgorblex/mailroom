"""Remote images fetched as mail arrives (``app.remote_image_copy``), so that showing them later
asks the sender's servers nothing and they never learn when, or whether, a message was opened
(``docs/requirements/mail-client.md``, *Images fetched on arrival*).

Whose mail is the user's choice (``User.images_on_arrival``, ``mode_of``): ``trusted``, the senders
whose images they always show, only where DMARC passed; ``everyone``; or ``off``. With the image
proxy off nothing is fetched ahead.

New mail the index's sync stores (never in Junk, Trash, Sent or Drafts) queues ``note_images`` per
message, under the mailbox's lock and behind the filter runs its arrival woke: a message a filter
moved is gone by then, and queued again where it went if that folder is one of these. The job reads
the message and writes its images down as waiting (``want``); ``fetch_images`` fetches those due
(``fetch_due``) through the image proxy's ``fetch_image``. What is
blocked stays blocked until the user shows it, but for a user who has ``everyone``'s fetched: a
message whose images are all answered from here is shown with them unasked (``shown_unasked``).

A copy is found by the user and its URL's hash (``copy_of``), so an image several messages share is
fetched once. One that failed ``RETRIES`` over is a failure for good, answered as one: fetched when
the message is opened, it would let a server that refuses the first fetch see the opening."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final, cast

from sqlalchemy import case, delete, func, select, update
from sqlalchemy.dialects.postgresql import insert

from mailroom.mail.image_proxy import ImageError, ProxiedImage, fetch_image, fits_token
from mailroom.models import MailIndexFolder, RemoteContentSender, RemoteImageCopy, User
from mailroom_core.mail import format_ref

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import Session

    from mailroom.auth.users import ImagesOnArrival
    from mailroom.mail.image_proxy import ImageProblem
    from mailroom_core.mail import IndexedMessage

logger = logging.getLogger(__name__)

SKIPPED_ROLES: Final = frozenset({"junk", "trash", "sent", "drafts"})
"""The folders whose new mail has nothing fetched: spam, and mail not received."""
SKIPPED_LABELS: Final = frozenset({"\\Sent", "\\Draft"})
"""Gmail's labels for those of them that All Mail holds."""
MAX_AGE: Final = timedelta(hours=24)
"""Mail that arrived on its server longer ago than this (moved, imported) is no new mail."""
KEPT: Final = timedelta(days=30)
"""How long a copy is kept after the last message showing it arrived."""
FRESH: Final = timedelta(days=1)
"""A copy older than this is fetched again when another message shows it."""
MAX_IMAGES: Final = 100
"""The images of one message fetched ahead at most; the others load when shown."""
MAX_USER_BYTES: Final = 500 * 1024 * 1024
"""The copies kept for one user; past it the ones fetched longest ago go."""
MAX_DAY_BYTES: Final = 200 * 1024 * 1024
"""What is fetched ahead for one user in ``DAY`` before the rest waits: mail must not make the
instance download without end."""
DAY: Final = timedelta(days=1)
RETRIES: Final = (
    timedelta(minutes=5),
    timedelta(minutes=30),
    timedelta(hours=6),
    timedelta(days=1),
)
"""The waits before an unavailable image is fetched again."""
FETCHED_AT_ONCE: Final = 6


def mode_of(db: Session, user_id: int, *, held: bool = False) -> ImagesOnArrival:
    """Whose images are fetched as the user's mail arrives: their choice, ``off`` without the
    image proxy. ``held``: a change of it waits until ``db``'s transaction ends."""
    query = select(User.image_proxy, User.images_on_arrival).where(User.id == user_id)
    row = db.execute(query.with_for_update(read=True) if held else query).one_or_none()
    if row is None or not row.image_proxy:
        return "off"
    return cast("ImagesOnArrival", row.images_on_arrival)


def queue_arrivals(
    db: Session,
    user_id: int,
    account_id: int,
    role: str | None,
    fresh: Sequence[IndexedMessage],
    now: datetime,
) -> int:
    """Queue ``note_images`` for each message of ``fresh``, new mail of a folder of ``role``, whose
    images the user has fetched on arrival (the caller commits); how many. Whether DMARC passed is
    left to the job, which reads the message."""
    if not fresh or role in SKIPPED_ROLES:
        return 0
    mode = mode_of(db, user_id)
    if mode == "off":
        return 0
    from mailroom.worker.tasks import defer_note_images

    trusted: set[str] = set()
    if mode == "trusted":
        trusted = set(
            db.scalars(
                select(RemoteContentSender.address).where(RemoteContentSender.user_id == user_id)
            )
        )
    queued = 0
    for message in fresh:
        arrived = message.received or message.date
        if arrived is not None and arrived < now - MAX_AGE:
            continue
        if SKIPPED_LABELS.intersection(message.gmail_labels):
            continue
        if mode == "trusted" and _sender(message) not in trusted:
            continue
        queued += defer_note_images(
            db, user_id=user_id, account_id=account_id, ref=format_ref(message.message_ref)
        )
    return queued


def _sender(message: IndexedMessage) -> str | None:
    if len(message.sender) != 1:
        return None
    return (message.sender[0].address or "").strip().lower()


def _url_hash(url: str) -> bytes:
    return hashlib.sha256(url.encode()).digest()


def want(db: Session, user_id: int, urls: Sequence[str], now: datetime) -> None:
    """Write the images at ``urls`` down as waiting to be fetched (the caller commits): not one
    with a copy under ``FRESH`` old, which is only kept longer. An older copy is still answered
    while it waits, and one that failed is fetched again now."""
    hashed = {_url_hash(url): url for url in dict.fromkeys(urls)}
    if not hashed:
        return
    copy = RemoteImageCopy
    statement = insert(copy).values(
        [
            {
                "user_id": user_id,
                "url_hash": url_hash,
                "url": url,
                "due_at": now,
                "kept_until": now + KEPT,
            }
            # In one order, so that two of these cannot deadlock.
            for url_hash, url in sorted(hashed.items())
        ]
    )
    new = statement.excluded
    again = copy.problem.is_not(None) | (
        copy.due_at.is_(None) & (copy.fetched_at.is_(None) | (copy.fetched_at < now - FRESH))
    )
    db.execute(
        statement.on_conflict_do_update(
            index_elements=[copy.user_id, copy.url_hash],
            set_={
                "url": case((again, new.url), else_=copy.url),
                "due_at": case((again, new.due_at), else_=copy.due_at),
                "attempts": case((again, 0), else_=copy.attempts),
                "kept_until": func.greatest(copy.kept_until, new.kept_until),
            },
        )
    )


@dataclass(frozen=True, slots=True)
class Copy:
    """What is known of an image: ``image``, the copy to answer; else ``problem``, why there is
    none and it must not be fetched now; else it still waits for its first fetch, and is fetched
    as the user shows it (``keep`` then)."""

    image: ProxiedImage | None
    problem: ImageProblem | None


def copy_of(db: Session, user_id: int, url: str) -> Copy | None:
    """The user's copy of the image at ``url``; None when there is none."""
    row = db.execute(
        select(
            RemoteImageCopy.content_type, RemoteImageCopy.content, RemoteImageCopy.problem
        ).where(RemoteImageCopy.user_id == user_id, RemoteImageCopy.url_hash == _url_hash(url))
    ).one_or_none()
    if row is None:
        return None
    if row.content is not None:
        return Copy(ProxiedImage(row.content_type, row.content), None)
    return Copy(None, cast("ImageProblem | None", row.problem))


def shown_unasked(
    db: Session, user_id: int, account_id: int, folder: str, urls: Sequence[str]
) -> bool:
    """Whether a message in ``folder`` shows its remote images, at ``urls``, without the user
    asking: they have ``everyone``'s fetched on arrival, and not one would be fetched now, each
    having a copy or a failure (``copy_of``). An image the proxy never serves (``fits_token``)
    does not count. Never in Junk, nor in a folder whose role is not known. With ``trusted``, a
    sender's images show by that trust alone: one forgotten since, or forged, is asked about."""
    wanted = {_url_hash(url) for url in urls if fits_token(url)}
    if not wanted or mode_of(db, user_id) != "everyone":
        return False
    known = db.execute(
        select(MailIndexFolder.role).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id == account_id,
            MailIndexFolder.path == folder,
        )
    ).one_or_none()
    if known is None or known.role == "junk":
        return False
    copy = RemoteImageCopy
    answered = select(func.count()).where(
        copy.user_id == user_id,
        copy.url_hash.in_(wanted),
        copy.content.is_not(None) | copy.problem.is_not(None),
    )
    return db.scalar(answered) == len(wanted)


def keep(
    db: Session, user_id: int, url: str, outcome: ProxiedImage | ImageError, now: datetime
) -> None:
    """Write down what a fetch of the image at ``url`` gave (the caller commits), if it is still
    wanted: the copy; or why there is none, to be fetched again while ``RETRIES`` last if it was
    only unavailable. A copy there was outlives a failure."""
    copy = RemoteImageCopy
    mine = (copy.user_id == user_id, copy.url_hash == _url_hash(url))
    row = db.execute(
        select(copy.attempts, copy.size, copy.fetched_at).where(*mine).with_for_update()
    ).one_or_none()
    if row is None:
        return
    # Whatever is fetched again within the day adds up: ``_under_budget`` counts it.
    lately = row.size if row.fetched_at is not None and row.fetched_at > now - DAY else 0
    if isinstance(outcome, ProxiedImage):
        db.execute(
            update(copy)
            .where(*mine)
            .values(
                url=None,
                due_at=None,
                attempts=0,
                fetched_at=now,
                problem=None,
                content_type=outcome.content_type,
                content=outcome.content,
                size=lately + len(outcome.content),
            )
        )
        return
    attempts = row.attempts
    again = outcome.code == "image_unavailable" and attempts < len(RETRIES)
    db.execute(
        update(copy)
        .where(*mine)
        .values(
            url=url if again else None,
            due_at=now + RETRIES[attempts] if again else None,
            attempts=attempts + 1,
            fetched_at=now,
            problem=outcome.code,
            size=lately + outcome.read,
        )
    )


def _under_budget(db: Session, now: datetime) -> list[int]:
    """The users with an image due and under ``MAX_DAY_BYTES`` in the ``DAY`` before ``now``,
    failed fetches counting as what they read."""
    copy = RemoteImageCopy
    due = select(copy.user_id).where(copy.due_at <= now)
    read = func.coalesce(func.sum(copy.size).filter(copy.fetched_at > now - DAY), 0)
    query = (
        select(copy.user_id)
        .where(copy.user_id.in_(due))
        .group_by(copy.user_id)
        .having(read < MAX_DAY_BYTES)
    )
    return list(db.scalars(query))


def _due(db: Session, now: datetime, limit: int) -> list[tuple[int, str]]:
    """The user and URL of the images due at ``now``: each user's longest waiting first, the users
    in turn, so that one's slow images do not hold up the others'."""
    copy = RemoteImageCopy
    turn = func.row_number().over(partition_by=copy.user_id, order_by=copy.due_at)
    rows = db.execute(
        select(copy.user_id, copy.url)
        .where(copy.due_at <= now, copy.user_id.in_(_under_budget(db, now)))
        .order_by(turn, copy.due_at)
        .limit(limit)
    )
    return [(user_id, url) for user_id, url in rows if url is not None]


async def _fetched(url: str) -> ProxiedImage | ImageError:
    try:
        return await fetch_image(url)
    except ImageError as exc:
        return exc
    except Exception as exc:
        # Its text may quote the URL: the log names its type only.
        logger.warning(
            "arrival_image_broke",
            extra={"event": "arrival_image_broke", "error_type": type(exc).__name__},
        )
        return ImageError("image_unavailable")


async def _fetched_all(urls: Sequence[str]) -> list[ProxiedImage | ImageError]:
    return await asyncio.gather(*(_fetched(url) for url in urls))


def fetch_due(db: Session, now: datetime) -> bool:
    """Fetch up to ``FETCHED_AT_ONCE`` of the images due at ``now``, any user's; whether there were
    any. Commits ``db``, which holds no connection while the servers answer."""
    # Written in ``want``'s order, so that the two cannot deadlock.
    due = sorted(_due(db, now, FETCHED_AT_ONCE), key=lambda one: (one[0], _url_hash(one[1])))
    db.commit()
    if not due:
        return False
    outcomes = asyncio.run(_fetched_all([url for _user_id, url in due]))
    for (user_id, url), outcome in zip(due, outcomes, strict=True):
        keep(db, user_id, url, outcome, now)
    for user_id in sorted({user_id for user_id, _url in due}):
        _trim(db, user_id)
    db.commit()
    kept = sum(isinstance(outcome, ProxiedImage) for outcome in outcomes)
    logger.info(
        "arrival_images_fetched",
        extra={"event": "arrival_images_fetched", "kept": kept, "failed": len(due) - kept},
    )
    return True


def any_due(db: Session, now: datetime) -> bool:
    """Whether ``fetch_due`` has something to fetch at ``now``."""
    return bool(_under_budget(db, now))


def _trim(db: Session, user_id: int) -> None:
    """Drop the user's copies past ``MAX_USER_BYTES``, the ones fetched longest ago."""
    copy = RemoteImageCopy
    sized = (
        select(
            copy.url_hash,
            func.sum(func.octet_length(copy.content))
            .over(order_by=(copy.fetched_at.desc(), copy.url_hash))
            .label("total"),
        )
        .where(copy.user_id == user_id, copy.content.is_not(None))
        .subquery()
    )
    past = select(sized.c.url_hash).where(sized.c.total > MAX_USER_BYTES)
    db.execute(
        delete(copy)
        .where(copy.user_id == user_id, copy.url_hash.in_(past))
        .execution_options(synchronize_session=False)
    )


def prune(db: Session, now: datetime) -> int:
    """Delete the copies kept until ``now`` (the caller commits); how many."""
    gone = db.execute(delete(RemoteImageCopy).where(RemoteImageCopy.kept_until <= now))
    return int(getattr(gone, "rowcount", 0) or 0)
