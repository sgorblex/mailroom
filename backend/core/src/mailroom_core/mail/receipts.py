"""Read receipts (message disposition notifications, RFC 8098): whether a message asks for one, and
the one the user agreed to send. Nothing here sends: the host asks the user each time, then takes
`read_receipt` through the gate as any other message."""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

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
    from mailroom_core.mail.structure import Structure

MDN_SENT: Final = "$MDNSent"
"""The keyword (RFC 3503) of a message whose receipt was sent or declined, in any client: it is
never asked about again. Only `mark_receipt_answered` sets it."""
_NOTIFICATION: Final = "message/disposition-notification"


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
        or any(part.type == _NOTIFICATION for part in structure.parts.values())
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
