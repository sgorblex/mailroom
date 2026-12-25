"""The user's answer to a message that asks for a read receipt, for the signed-in user only: no
token or MCP tool reaches it."""

from __future__ import annotations

from typing import TYPE_CHECKING

from pydantic import BaseModel

from mailroom.api.deps import Context, CurrentUser
from mailroom.api.routes.mail._shared import Ref, mail_router
from mailroom.mail import service

if TYPE_CHECKING:
    from mailroom_core.mail import ReceiptRequest


class ReceiptAsked(BaseModel):
    to: str
    """Where it would go: the sender's choice, which may not be the From address."""
    answers_as: str
    """The identity it would go from."""

    @classmethod
    def of(cls, request: ReceiptRequest) -> ReceiptAsked:
        return cls(to=request.to, answers_as=request.sender.address)


class ReceiptAccepted(BaseModel):
    send_id: str


@mail_router.post("/messages/{ref}/receipt", status_code=202)
def send_receipt(ref: Ref, ctx: Context, user: CurrentUser) -> ReceiptAccepted:
    """The read receipt the message asks for, sent by mail; the send is followed as any other.
    Asked again, it answers the send it made."""
    return ReceiptAccepted(send_id=service.send_receipt(ctx, user.id, ref).send_id)


@mail_router.post("/messages/{ref}/receipt/decline", status_code=204)
def decline_receipt(ref: Ref, ctx: Context, user: CurrentUser) -> None:
    service.decline_receipt(ctx, user.id, ref)
