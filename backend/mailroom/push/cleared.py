"""Notifications of pushed new mail closed once they no longer matter
(``docs/requirements/mail-client.md``, *Push notifications*, *Cleared*): a message pushed one by
one (its candidate keeps the ref and folder it was pushed as, ``mailroom.push.new_mail``) that has
since been read, moved out of that folder, deleted or marked Handled, anywhere (in Mailroom, by a
filter or in another client), is cleared: one ``clear`` push tells the user's devices to close the
notifications of the messages cleared together (their tags, ``CLEAR_KIND``).

**When**: each change of an indexed folder that the index announces (``index.writes.notify``) on
an account with a notification still shown queues ``clear_pushed`` for the account, one waiting
at a time (``queue_check``); the job reads the index after the change commits. What the index
cannot see (a folder off it) is never cleared, and a candidate a day old has gone
(``new_mail.prune``) with its notification left to the user.

**What counts**, read from the message's row where it was pushed (by its ref; on Gmail All Mail's,
its labels standing for the folder): no such row any more (moved, deleted, or the folder's
UIDVALIDITY changed), ``\\Seen``, or Handled as its account keeps the mark
(``mailroom.accounts.handled``; with the star as the mark, a star). Each message is cleared once.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Final

from sqlalchemy import select, update

from mailroom.accounts.handled import handled_mark
from mailroom.filters.own import label_folders
from mailroom.filters.transfers import inbox_folded
from mailroom.mail.index.reads import is_handled
from mailroom.models import MailIndexFolder, MailIndexMessage, PushCandidate
from mailroom.push.new_mail import KEPT, tag_of
from mailroom.push.payload import PushPayload
from mailroom_core import mail as core
from mailroom_core.mail import MailError

if TYPE_CHECKING:
    from collections.abc import Mapping

    from procrastinate.types import JSONDict, JSONValue
    from sqlalchemy.orm import Session

    from mailroom_core.mail import HandledMark

logger = logging.getLogger(__name__)

CLEAR_KIND: Final = "clear"
MAX_TAGS: Final = 40
"""Tags one ``clear`` push carries at most: 40 of 64 characters fit a push message well."""
_SEEN: Final = "\\Seen"


def has_shown(db: Session, user_id: int, account_id: int) -> bool:
    """Whether a notification of the account's pushed mail may still be shown: one pushed one by
    one, not cleared yet."""
    found = db.scalar(
        select(PushCandidate.id)
        .where(
            PushCandidate.user_id == user_id,
            PushCandidate.account_id == account_id,
            PushCandidate.pushed_ref.is_not(None),
            PushCandidate.cleared_at.is_(None),
        )
        .limit(1)
    )
    return found is not None


def queue_check(db: Session, user_id: int, account_id: int) -> None:
    """Queue ``clear_pushed`` for the account inside ``db``'s transaction (the caller commits)
    when a notification of its mail may still be shown; one waiting is enough."""
    if not has_shown(db, user_id, account_id):
        return
    from mailroom.worker.tasks import queue_clear_pushed

    queue_clear_pushed(db, user_id, account_id)


def clear(db: Session, user_id: int, account_id: int, *, now: datetime | None = None) -> int:
    """Clear the account's pushed mail read, moved or Handled since: mark each cleared and queue
    the ``clear`` pushes of their tags (``MAX_TAGS`` a push). Commits ``db``; how many."""
    from mailroom.worker.tasks import defer_push

    now = now or datetime.now(UTC)
    rows = db.execute(
        select(PushCandidate.id, PushCandidate.pushed_ref, PushCandidate.pushed_folder)
        .where(
            PushCandidate.user_id == user_id,
            PushCandidate.account_id == account_id,
            PushCandidate.pushed_ref.is_not(None),
            PushCandidate.cleared_at.is_(None),
            PushCandidate.arrived_at > now - KEPT,
        )
        .order_by(PushCandidate.id)
    ).all()
    if not rows:
        return 0
    mark = handled_mark(db, user_id, account_id)
    done = [
        row.id
        for row in rows
        if row.pushed_ref is not None
        and _done_with(db, user_id, row.pushed_ref, row.pushed_folder or "", mark)
    ]
    # A check running alongside (one queued while this one ran) clears none of these twice.
    cleared = (
        db.scalars(
            update(PushCandidate)
            .where(PushCandidate.id.in_(done), PushCandidate.cleared_at.is_(None))
            .values(cleared_at=now)
            .returning(PushCandidate.pushed_ref)
        ).all()
        if done
        else []
    )
    if cleared:
        tags = [tag_of(ref) for ref in cleared if ref is not None]
        for start in range(0, len(tags), MAX_TAGS):
            push: JSONDict = {"kind": CLEAR_KIND, "tags": list(tags[start : start + MAX_TAGS])}
            defer_push(db, user_id=user_id, push=push)
        logger.info(
            "push_cleared",
            extra={
                "event": "push_cleared",
                "user_id": user_id,
                "account_id": account_id,
                "cleared": len(cleared),
            },
        )
    db.commit()
    return len(cleared)


def _done_with(db: Session, user_id: int, text_ref: str, folder: str, mark: HandledMark) -> bool:
    """Whether the message pushed as ``text_ref`` from ``folder`` is read, gone from there or
    Handled, as the index has it; False when the index cannot tell (a folder off it)."""
    try:
        ref = core.parse_ref(text_ref)
    except MailError:
        return True
    index_folder = db.execute(
        select(MailIndexFolder.id, MailIndexFolder.uid_validity).where(
            MailIndexFolder.user_id == user_id,
            MailIndexFolder.account_id == ref.account,
            MailIndexFolder.path == ref.folder,
            MailIndexFolder.enabled,
        )
    ).first()
    if index_folder is None or index_folder.uid_validity is None:
        return False
    if index_folder.uid_validity != ref.uid_validity:
        return True
    row = db.execute(
        select(
            MailIndexMessage.flags,
            MailIndexMessage.labels,
            MailIndexMessage.gm_msgid,
            is_handled(mark).label("handled"),
        ).where(
            MailIndexMessage.folder_id == index_folder.id,
            MailIndexMessage.user_id == user_id,
            MailIndexMessage.uid == ref.uid,
        )
    ).first()
    if row is None or _SEEN in row.flags or row.handled:
        return True
    if row.gm_msgid is not None:
        # All Mail's row: still in the folder it was pushed from while it keeps that label.
        standing = {inbox_folded(each) for each in label_folders(row.labels)}
        return inbox_folded(folder) not in standing
    return False


def payload_of(push: Mapping[str, JSONValue]) -> PushPayload:
    """The payload of a ``clear`` push: the tags of the notifications to close, in ``data``.
    ``ValueError`` for anything else."""
    tags = push.get("tags")
    if push.get("kind") != CLEAR_KIND or not isinstance(tags, list):
        msg = "not a clear push"
        raise ValueError(msg)
    strings = [each for each in tags if isinstance(each, str)]
    kept: list[JSONValue] = list(strings[:MAX_TAGS])
    return PushPayload(kind=CLEAR_KIND, title="", data={"tags": kept})
