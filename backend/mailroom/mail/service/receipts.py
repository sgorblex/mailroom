"""The user's answer to a message that asks for a read receipt: sent through the gate, or declined.
Only the user at the web answers, one message at a time; nothing sends a receipt by itself.

An answer is remembered twice: on the message (``$MDNSent``), where its server keeps keywords, so
that other mail clients do not ask again, and in ``app.receipt_answered``, for those that keep none
(Gmail). Either one is an answer.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import TYPE_CHECKING, Literal, NamedTuple

from sqlalchemy.dialects.postgresql import insert

from mailroom.audit import WEB, AuditTrail
from mailroom.errors import mail_refusal
from mailroom.mail.returned_receipts import message_hash
from mailroom.mail.service._shared import _accounts, _call, _message_ref, _usable
from mailroom.mail.service.compose import _subject_cut, _writable
from mailroom.mail.service.send import _admit, _Outgoing
from mailroom.models import ReceiptAnswered
from mailroom_core import mail as core
from mailroom_core import send as gate
from mailroom_core.mail import MESSAGES, AuditItem, MailError

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy.orm import Session

    from mailroom.context import AppContext
    from mailroom.mail.service.compose import SendView
    from mailroom_core.config import AccountConfig
    from mailroom_core.mail import MailConnections, MessageRef, MessageView, ReceiptRequest

logger = logging.getLogger(__name__)

NO_RECEIPT = "This message asks for no read receipt, or was answered already."


class ReceiptAnswer(NamedTuple):
    """What became of a message's request for a receipt."""

    answer: Literal["sent", "declined", "unknown"]
    """``unknown``: answered, in another mail client or before Mailroom kept which."""
    at: datetime | None
    """When the user answered here."""


def _remembered(
    db: Session, user_id: int, account_id: int, request: ReceiptRequest
) -> ReceiptAnswered | None:
    return db.get(ReceiptAnswered, (user_id, account_id, message_hash(request.message_id)))


def _remember(
    ctx: AppContext, user_id: int, account_id: int, request: ReceiptRequest, *, sent: bool | None
) -> None:
    statement = insert(ReceiptAnswered).values(
        user_id=user_id,
        account_id=account_id,
        message_id_hash=message_hash(request.message_id),
        sent=sent,
    )
    with ctx.session_maker.begin() as db:
        db.execute(statement.on_conflict_do_nothing())


def receipt_answer(db: Session, user_id: int, view: MessageView) -> ReceiptAnswer | None:
    """The user's answer to the receipt ``view`` asks for; None while there is none."""
    request = view.receipt
    if request is None:
        return None
    row = _remembered(db, user_id, view.account, request)
    if row is None:
        return ReceiptAnswer("unknown", None) if request.answered else None
    if row.sent is None:
        return ReceiptAnswer("unknown", row.created_at)
    return ReceiptAnswer("sent" if row.sent else "declined", row.created_at)


def _key(account_id: int, request: ReceiptRequest) -> str:
    return f"receipt/{account_id}/{message_hash(request.message_id)}"


def _asked(
    connections: MailConnections, message: MessageRef, account: AccountConfig
) -> tuple[ReceiptRequest, str]:
    """What the message asks for, answered or not, with its subject."""
    view = core.read_message(connections, message, account=account, body_chars=1)
    if view.receipt is None:
        raise MailError("invalid_argument", NO_RECEIPT)
    return view.receipt, view.subject


def _mark(connections: MailConnections, message: MessageRef) -> None:
    """``$MDNSent`` on the message; a failure is only logged, as the app remembers the answer."""
    try:
        core.mark_receipt_answered(connections, message)
    except Exception as error:
        logger.warning(
            "receipt_not_marked",
            extra={"event": "receipt_not_marked", "error_type": type(error).__name__},
        )


def send_receipt(ctx: AppContext, user_id: int, ref: str) -> SendView:
    """Sends the read receipt the message ``ref`` asks for, on the user's word, and answers once it
    is admitted (follow it with ``read_send``). Its key is the message's: a message has one receipt
    ever, so asking again answers the send it made. A failed one may be sent again."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    _usable(ctx, user_id, accounts, message.account)
    account = accounts.config(message.account)
    _writable(account)

    def build(connections: MailConnections) -> _Outgoing:
        request, subject = _asked(connections, message, account)
        key = _key(account.id, request)
        with ctx.session_maker() as db:
            row = _remembered(db, user_id, account.id, request)
        answered = request.answered or row is not None
        sent = ctx.store(user_id).send_state_by_key(key)
        # Answered with a failed send: declined after it, or sent from another mail client.
        if answered and (sent is None or sent.state == "failed"):
            raise MailError("invalid_argument", NO_RECEIPT)
        if sent is not None and sent.state == "sent" and not answered:
            # What followed that send was cut short: it would be asked for again for ever.
            _remember(ctx, user_id, account.id, request, sent=True)
        receipt = core.read_receipt(request, subject)

        def remember(settling: MailConnections, _filed: bool) -> tuple[gate.SendNote, ...]:
            try:
                _remember(ctx, user_id, account.id, request, sent=True)
            finally:
                _mark(settling, message)
            return ()

        return _Outgoing(
            replace(receipt, subject=_subject_cut(receipt.subject)),
            None,
            key,
            remember,
            lambda _filed: (),
        )

    started = _admit(ctx, user_id, accounts, account, WEB, build, by="user", confirm_resend=False)
    if isinstance(started, gate.Drafted):  # the user's own send is never only drafted
        raise mail_refusal("invalid_argument", MESSAGES["invalid_argument"])
    return started


def decline_receipt(ctx: AppContext, user_id: int, ref: str) -> Literal["declined", "unknown"]:
    """Remembers that the user sends no receipt for the message ``ref``; its sender is told
    nothing. ``unknown``: one may have gone already, so it is kept as answered, not as declined.
    Refused once a receipt went, is going, or was answered for elsewhere; declining again changes
    nothing."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    trail = AuditTrail(ctx.session_maker, user_id, WEB, "receipt_decline")

    def decline(connections: MailConnections) -> Literal["declined", "unknown"]:
        request, _subject = _asked(connections, message, account)
        with ctx.session_maker() as db:
            row = _remembered(db, user_id, account.id, request)
        if row is not None and row.sent is False:
            return "declined"
        sent = ctx.store(user_id).send_state_by_key(_key(account.id, request))
        gone = sent is not None and sent.state in ("sending", "sent")
        if row is not None or request.answered or gone:
            raise MailError("invalid_argument", NO_RECEIPT)
        unknown = sent is not None and sent.state == "unknown"
        _remember(ctx, user_id, account.id, request, sent=None if unknown else False)
        trail.note(
            AuditItem(
                account=account.id,
                folder=message.folder,
                uid=message.uid,
                message_id=request.message_id,
                result="ok",
            )
        )
        _mark(connections, message)
        return "unknown" if unknown else "declined"

    return _call(ctx, user_id, accounts, "mail_receipt_declined", "web", account.id, decline)
