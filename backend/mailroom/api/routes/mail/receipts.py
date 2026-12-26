"""The user's answer to a message that asks for a read receipt: theirs, or a token's that holds
``mail_receipts``."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from pydantic import AwareDatetime, BaseModel

from mailroom.api.deps import Context, CurrentUser
from mailroom.api.routes.mail._shared import Ref, mail_router
from mailroom.api.token_access import open_to_tokens
from mailroom.mail import service

if TYPE_CHECKING:
    from collections.abc import Collection

    from mailroom.mail.returned_receipts import Returned
    from mailroom.mail.service import ReceiptAnswer
    from mailroom_core.mail import ReceiptRequest


class ReceiptAsked(BaseModel):
    to: str
    """Where it would go: the sender's choice, which may not be the From address."""
    answers_as: str
    """The identity it would go from."""
    answer: Literal["sent", "declined", "unknown"] | None
    """What the user answered; ``unknown`` in another mail client. Null: ask them."""
    answered_at: AwareDatetime | None

    @classmethod
    def of(cls, request: ReceiptRequest, answer: ReceiptAnswer | None) -> ReceiptAsked:
        return cls(
            to=request.to,
            answers_as=request.sender.address,
            answer=None if answer is None else answer.answer,
            answered_at=None if answer is None else answer.at,
        )


class ReceiptBack(BaseModel):
    """A receipt that came back: its sender's word, which anyone could have written."""

    address: str
    """Where it came from."""
    asked: bool
    """The message went to that address."""
    opened: bool
    """It says the message was opened; false: that it was deleted."""
    received: AwareDatetime

    @classmethod
    def of(cls, receipt: Returned, asked_of: Collection[str]) -> ReceiptBack:
        return cls(
            address=receipt.sender,
            asked=receipt.sender in asked_of,
            opened=receipt.opened,
            received=receipt.received,
        )


class ReceiptAccepted(BaseModel):
    send_id: str


class ReceiptDeclined(BaseModel):
    answer: Literal["declined", "unknown"]
    """``unknown``: one may have gone already."""


@mail_router.post("/messages/{ref}/receipt", status_code=202)
@open_to_tokens("mail_receipts")
def send_receipt(ref: Ref, ctx: Context, user: CurrentUser) -> ReceiptAccepted:
    """The read receipt the message asks for, sent by mail; the send is followed as any other.
    Asked again, it answers the send it made."""
    send = service.send_receipt(ctx, user.id, ref, origin=ctx.origin)
    return ReceiptAccepted(send_id=send.send_id)


@mail_router.post("/messages/{ref}/receipt/decline")
@open_to_tokens("mail_receipts")
def decline_receipt(ref: Ref, ctx: Context, user: CurrentUser) -> ReceiptDeclined:
    return ReceiptDeclined(answer=service.decline_receipt(ctx, user.id, ref, origin=ctx.origin))
