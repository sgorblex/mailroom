"""The drafts that answer a message (``docs/requirements/mail-client.md``, *Drafts that answer a
message*), from the index's rows only: a server is never asked. Rows are mail-derived and
untrusted: nothing here logs them."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from sqlalchemy import and_, func, or_, select

from mailroom.mail.index.reads import ready_folders
from mailroom.models import MailIndexFolder, MailIndexMessage, ScheduledSend
from mailroom_core.mail import MessageRef, format_ref

if TYPE_CHECKING:
    from collections.abc import Collection
    from datetime import datetime

    from sqlalchemy.orm import Session

    from mailroom.reach import Reach

MAX_ANSWERING: Final = 10
_DRAFT_LABEL: Final = "\\Draft"


@dataclass(frozen=True, slots=True)
class AnsweringDraft:
    """A draft whose In-Reply-To names a message asked about (``answers``, its Message-ID)."""

    ref: str
    """As the index holds it: on Gmail, its All Mail copy's."""
    account: int
    answers: str
    message_id: str | None
    saved_at: datetime
    preview: str
    send_at: datetime | None
    """When its held send goes; None for a draft that is not held."""
    send_failed: bool
    """Its held send will not go."""


def answering_drafts(
    db: Session, user_id: int, reach: Reach, message_ids: Collection[str]
) -> list[AnsweringDraft]:
    """The user's drafts that answer one of ``message_ids``, in any account within ``reach``, the
    last saved first, at most ``MAX_ANSWERING``: rows of the Drafts folders by their role, on
    Gmail All Mail's labelled ``\\Draft``. Of a draft's versions (one Message-ID) the last."""
    message, folder, held = MailIndexMessage, MailIndexFolder, ScheduledSend
    found: list[AnsweringDraft] = []
    seen: set[tuple[int, str]] = set()
    rows = db.execute(
        select(
            message,
            folder.account_id,
            folder.path,
            folder.uid_validity,
            held.send_at,
            held.state,
        )
        .join(folder, and_(folder.id == message.folder_id, folder.user_id == message.user_id))
        .outerjoin(
            held,
            and_(
                held.user_id == message.user_id,
                held.account_id == folder.account_id,
                held.message_id == message.message_id,
            ),
        )
        .where(
            message.user_id == user_id,
            message.in_reply_to.in_(sorted(message_ids)),
            *ready_folders(user_id),
            reach.covers(folder.account_id),
            or_(
                folder.role == "drafts",
                and_(
                    # A role not written yet is All Mail's, as for its other readers.
                    func.coalesce(folder.role, "all") == "all",
                    message.labels.contains([_DRAFT_LABEL]),
                ),
            ),
        )
        .order_by(
            message.received.desc(), message.folder_id.desc(), message.uid.desc(), held.send_at
        )
    )
    for row, account, path, uid_validity, send_at, state in rows:
        if row.message_id is not None:
            if (account, row.message_id) in seen:
                continue
            seen.add((account, row.message_id))
        found.append(
            AnsweringDraft(
                ref=format_ref(MessageRef(account, path, uid_validity or 0, row.uid)),
                account=account,
                answers=row.in_reply_to or "",
                message_id=row.message_id,
                saved_at=row.received,
                preview=row.snippet or "",
                send_at=send_at,
                send_failed=state == "failed",
            )
        )
    return found[:MAX_ANSWERING]
