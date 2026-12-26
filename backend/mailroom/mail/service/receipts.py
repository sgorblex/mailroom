"""The user's answer to a message that asks for a read receipt: sent through the gate, or declined.
Only on the user's word, one message at a time: theirs at the web, or a call of its own from an
agent they approved for it, as far as the account's send mode lets it. Nothing sends one by itself.

An answer is remembered twice: on the message (``$MDNSent``), where its server keeps keywords, so
that other mail clients do not ask again, and in ``app.receipt_answered``, for those that keep none
(Gmail). Either one is an answer.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import TYPE_CHECKING, Literal, NamedTuple

from sqlalchemy.dialects.postgresql import insert

from mailroom.audit import WEB, AuditTrail, Origin
from mailroom.errors import mail_refusal
from mailroom.mail.returned_receipts import message_hash
from mailroom.mail.service._shared import (
    _accounts,
    _call,
    _message_ref,
    _usable,
)
from mailroom.mail.service.compose import _subject_cut, _writable
from mailroom.mail.service.send import _admit, _Outgoing, _sending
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
    from mailroom_core.store import SendRecord, SendState

logger = logging.getLogger(__name__)

ALREADY_SENT = "The read receipt for this message was sent already: nothing went out now."
NO_RECEIPT = "This message asks for no read receipt, or was answered already."
IN_JUNK = "No read receipt goes for a message in Junk: it would confirm the address to a spammer."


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


def _send_state(
    ctx: AppContext, user_id: int, account_id: int, request: ReceiptRequest
) -> SendState | None:
    send = ctx.store(user_id).send_state_by_key(_key(account_id, request))
    return None if send is None else send.state


def receipt_send_state(ctx: AppContext, user_id: int, view: MessageView) -> SendState | None:
    """How far the receipt ``view`` asks for got, sent from here; None when none was."""
    request = view.receipt
    return None if request is None else _send_state(ctx, user_id, view.account, request)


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


def _in_junk(connections: MailConnections, message: MessageRef) -> bool:
    """Whether ``message`` is in its account's Junk. A folder list that fails refuses the send:
    not knowing is no reason to let a receipt out."""
    try:
        return message.folder == connections.special_folder(message.account, "junk").path
    except MailError as error:
        if error.code != "unsupported":
            raise
        return False


def _refusal(
    connections: MailConnections,
    message: MessageRef,
    account: AccountConfig,
    receipt: core.MessageInput,
    earlier: SendRecord | None,
    *,
    agent: bool,
) -> MailError | None:
    """Why ``receipt`` may not go. The user asking again for one that went, or is going, gets that
    send; an agent is told, as it would say that one went now. An agent's is refused, too, where
    the send mode would only draft it: a draft of a receipt is no use to anybody."""
    if earlier is not None and earlier.state != "failed":
        if not agent:
            return None
        if earlier.state == "unknown":
            return MailError("delivery_unknown")
        return MailError("invalid_argument", ALREADY_SENT)
    if _in_junk(connections, message):
        return MailError("invalid_argument", IN_JUNK)
    if agent and not gate.sends_now(account, receipt, "agent"):
        why = ", and the address is not auto-approved" if account.send_mode == "approval" else ""
        return MailError(
            "invalid_argument",
            f"No receipt was sent: this account's send mode is {account.send_mode}{why}. The user "
            "can send it themselves, from the message in Mailroom.",
        )
    return None


def send_receipt(ctx: AppContext, user_id: int, ref: str, *, origin: Origin = WEB) -> SendView:
    """Sends the read receipt the message ``ref`` asks for, on the user's word, and answers once it
    is admitted (follow it with ``read_send``). Its key is the message's: a message has one receipt
    ever, so the user asking again gets the send it made. A failed one may be sent again.
    ``_refusal`` says when none goes, an agent's above all."""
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
        receipt = replace(receipt, subject=_subject_cut(receipt.subject))
        refusal = _refusal(connections, message, account, receipt, sent, agent=origin.agent)
        if refusal is not None:
            item = core.outgoing_item(account.id, receipt, refusal.code)
            _sending(ctx, user_id, origin).note(
                replace(item, mode=account.send_mode, by=origin.actor, delivery="refused")
            )
            raise refusal

        def remember(settling: MailConnections, _filed: bool) -> tuple[gate.SendNote, ...]:
            try:
                _remember(ctx, user_id, account.id, request, sent=True)
            finally:
                _mark(settling, message)
            return ()

        return _Outgoing(
            receipt,
            None,
            key,
            remember,
            lambda _filed: (),
        )

    started = _admit(
        ctx, user_id, accounts, account, origin, build, by=origin.actor, confirm_resend=False
    )
    if isinstance(started, gate.Drafted):  # never: an agent's was refused above
        raise mail_refusal("invalid_argument", MESSAGES["invalid_argument"])
    return started


def decline_receipt(
    ctx: AppContext, user_id: int, ref: str, *, origin: Origin = WEB
) -> Literal["declined", "unknown"]:
    """Remembers that the user sends no receipt for the message ``ref``; its sender is told
    nothing. ``unknown``: one may have gone already, so it is kept as answered, not as declined.
    Refused once a receipt went, is going, or was answered for elsewhere; declining again changes
    nothing."""
    accounts = _accounts(ctx, user_id)
    message = _message_ref(ctx, user_id, accounts, ref)
    account = accounts.config(message.account)
    trail = AuditTrail(ctx.session_maker, user_id, origin, "receipt_decline")

    def decline(connections: MailConnections) -> Literal["declined", "unknown"]:
        request, _subject = _asked(connections, message, account)
        with ctx.session_maker() as db:
            row = _remembered(db, user_id, account.id, request)
        if row is not None and row.sent is False:
            return "declined"
        state = _send_state(ctx, user_id, account.id, request)
        if row is not None or request.answered or state in ("sending", "sent"):
            raise MailError("invalid_argument", NO_RECEIPT)
        unknown = state == "unknown"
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

    return _call(ctx, user_id, accounts, "mail_receipt_declined", origin.via, account.id, decline)
