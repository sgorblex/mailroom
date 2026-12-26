"""Read receipts (message disposition notifications, RFC 8098): whether a message asks for one, and
the one the user agreed to send; and the receipts that come back for the user's own mail. Nothing
here sends: the host asks the user each time, then takes `read_receipt` through the gate as any
other message."""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from mailroom_core.mail._mime import header_fields, well_formed
from mailroom_core.mail.compose import MessageInput, OutgoingReceipt
from mailroom_core.mail.identity import from_identity
from mailroom_core.mail.recipients import Mailbox
from mailroom_core.mail.ref import check_fresh

if TYPE_CHECKING:
    from collections.abc import Collection

    from mailroom_core.config import AccountConfig
    from mailroom_core.mail.identity import Addressed
    from mailroom_core.mail.imap import MailboxContext, MailConnections
    from mailroom_core.mail.message_headers import MessageHeaders
    from mailroom_core.mail.ref import MessageRef
    from mailroom_core.mail.structure import MimePart, Structure

MDN_SENT: Final = "$MDNSent"
"""The keyword (RFC 3503) of a message whose receipt was sent or declined, in any client: it is
never asked about again. Only `mark_receipt_answered` sets it."""
_NOTIFICATION: Final = "message/disposition-notification"
MAX_NOTIFICATION_BYTES: Final = 8 * 1024
"""Of a disposition notification, what is read: it is a few short fields."""


@dataclass(frozen=True, slots=True)
class ReceiptRequest:
    """A message's wish for a read receipt."""

    to: str
    """Where it asks for it: the sender's choice, not always the From address."""
    sender: Mailbox
    """The account's identity it would go from."""
    message_id: str
    answered: bool
    """The message holds `MDN_SENT`."""


@dataclass(frozen=True, slots=True)
class ReturnedReceipt:
    """What a receipt that arrived says, by whoever sent it: anyone who knows a Message-ID can
    write one."""

    message_id: str
    """The message it is about, by its `Original-Message-ID`."""
    opened: bool
    """It was displayed; False: deleted, not said to have been opened."""


def notification_part(structure: Structure) -> MimePart | None:
    """The disposition notification of a message that is a read receipt."""
    return next((part for part in structure.parts.values() if part.type == _NOTIFICATION), None)


def returned_receipt(notification: bytes) -> ReturnedReceipt | None:
    """What the disposition notification of a receipt says (RFC 8098, 3.2). None when it names no
    message, or says neither that it was displayed nor deleted (one only processed or passed on)."""
    fields = header_fields(notification)
    original = next(iter(fields.get("original-message-id", [])), "").strip()
    disposition = next(iter(fields.get("disposition", [])), "")
    kind = disposition.rpartition(";")[2].partition("/")[0].strip().lower()
    if not original or kind not in ("displayed", "deleted"):
        return None
    return ReturnedReceipt(well_formed(original), kind == "displayed")


def receipts_asked_of(
    account: AccountConfig,
    headers: MessageHeaders,
    *,
    senders: Collection[str],
    recipients: Collection[str],
    flags: Collection[str],
) -> tuple[str, ...] | None:
    """The addresses, lower case, that the account's own message asks for a receipt: all it went
    to. None for someone else's message, a draft, or one that asks for none."""
    own = {identity.address.lower() for identity in account.identities}
    if (
        headers.receipt_to is None
        or "\\draft" in {flag.lower() for flag in flags}
        or own.isdisjoint(sender.lower() for sender in senders)
    ):
        return None
    return tuple(dict.fromkeys(recipient.lower() for recipient in recipients))


def receipt_request(
    account: AccountConfig,
    headers: MessageHeaders,
    structure: Structure,
    addressed: Addressed,
    *,
    senders: Collection[str],
    message_id: str | None,
    flags: Collection[str],
) -> ReceiptRequest | None:
    """The receipt a message asks for (`MessageHeaders.receipt_to`), None when it may have none: a
    receipt itself, a draft, the account's own mail, or one with no Message-ID to name."""
    to = headers.receipt_to
    if to is None or message_id is None:
        return None
    held = {flag.lower() for flag in flags}
    own = {identity.address.lower() for identity in account.identities}
    if (
        "\\draft" in held
        or not own.isdisjoint({to, *(sender.lower() for sender in senders)})
        or notification_part(structure) is not None
    ):
        return None
    return ReceiptRequest(
        to=to,
        sender=from_identity(account, None, addressed),
        message_id=message_id,
        answered=MDN_SENT.lower() in held,
    )


def read_receipt(request: ReceiptRequest, subject: str) -> MessageInput:
    """The receipt of the message `subject` that made `request`: that it was shown, by the user's
    own hand (`manual-action/MDN-sent-manually`)."""
    lines = [
        f"This is a read receipt for the message you sent to {request.sender.address}.",
        *([subject] if subject else []),
        "It was opened. That does not mean that it was read or understood.",
    ]
    return MessageInput(
        sender=request.sender,
        to=(Mailbox(request.to),),
        subject=f"Read: {subject}" if subject else "Read",
        text="\n\n".join(lines) + "\n",
        in_reply_to=request.message_id,
        references=(request.message_id,),
        auto_replied=True,
        receipt=OutgoingReceipt(request.message_id),
    )


def mark_receipt_answered(connections: MailConnections, ref: MessageRef) -> bool:
    """Sets `MDN_SENT` on the message where the folder keeps keywords (`MailboxContext.keywords`),
    and returns whether it did; elsewhere, Gmail included, the host remembers the answer."""

    def run(context: MailboxContext) -> bool:
        check_fresh(ref, context.uid_validity)
        if context.keywords:
            context.client.add_flags([ref.uid], [MDN_SENT.encode()], silent=True)
        return context.keywords

    return connections.with_mailbox(ref.account, ref.folder, False, run)
