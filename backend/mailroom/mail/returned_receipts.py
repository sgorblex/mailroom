"""The read receipts that came back for the user's own mail: written down as the mail index stores
the receipt's mail (``mailroom.mail.index.sync``), so that the message it is about still shows it
once that mail is deleted, and read with that message.

A receipt is its sender's word, and anyone who knows the Message-ID can write one: it is shown as
coming from an address, never as proof that the message was read.
"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Final, NamedTuple

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from mailroom.models import ReceiptReturned

if TYPE_CHECKING:
    from collections.abc import Sequence
    from datetime import datetime

    from sqlalchemy.orm import Session

    from mailroom_core.mail import IndexedMessage, MessageView

SHOWN: Final = 50
"""Of one message's receipts, the first ones shown."""
_SKIPPED_ROLES: Final = frozenset({"junk", "sent", "drafts"})


class Returned(NamedTuple):
    """One receipt that came back."""

    sender: str
    """The address it came from, lower case."""
    opened: bool
    """It says the message was opened; False: that it was deleted."""
    received: datetime


def message_hash(message_id: str) -> str:
    """The SHA-256 a message is known by in the receipts' tables."""
    return hashlib.sha256(message_id.encode("utf-8", "replace")).hexdigest()


def record_returned(
    db: Session,
    user_id: int,
    account_id: int,
    role: str | None,
    messages: Sequence[IndexedMessage],
) -> None:
    """Write down the receipts among ``messages``, stored in a folder of role ``role``: one per
    message and sender, the first to arrive; that the message was opened outweighs that it was
    deleted. None from Junk, nor of the user's own."""
    if role in _SKIPPED_ROLES:
        return
    found: dict[tuple[str, str], tuple[bool, datetime]] = {}
    for message in messages:
        receipt, received = message.receipt, message.received
        sender = message.sender[0].address if message.sender else None
        if receipt is None or received is None or not sender or "\\Sent" in message.gmail_labels:
            continue
        key = (message_hash(receipt.message_id), sender.lower())
        opened, first = found.get(key, (False, received))
        found[key] = (opened or receipt.opened, min(first, received))
    if not found:
        return
    rows = [
        {
            "user_id": user_id,
            "account_id": account_id,
            "message_id_hash": about,
            "sender": sender,
            "opened": opened,
            "received": received,
        }
        for (about, sender), (opened, received) in found.items()
    ]
    statement = insert(ReceiptReturned).values(rows)
    db.execute(
        statement.on_conflict_do_update(
            index_elements=[
                ReceiptReturned.user_id,
                ReceiptReturned.account_id,
                ReceiptReturned.message_id_hash,
                ReceiptReturned.sender,
            ],
            set_={
                "opened": ReceiptReturned.opened | statement.excluded.opened,
                "received": func.least(ReceiptReturned.received, statement.excluded.received),
            },
        )
    )


def returned(db: Session, user_id: int, view: MessageView) -> list[Returned] | None:
    """The receipts that came back for the user's message ``view``, first come first; None when
    it is not theirs or asked for none."""
    if view.receipts_asked_of is None:
        return None
    if view.message_id is None:
        return []
    rows = db.execute(
        select(ReceiptReturned.sender, ReceiptReturned.opened, ReceiptReturned.received)
        .where(
            ReceiptReturned.user_id == user_id,
            ReceiptReturned.account_id == view.account,
            ReceiptReturned.message_id_hash == message_hash(view.message_id),
        )
        .order_by(ReceiptReturned.received, ReceiptReturned.sender)
        .limit(SHOWN)
    )
    return [Returned(sender, opened, received) for sender, opened, received in rows]
