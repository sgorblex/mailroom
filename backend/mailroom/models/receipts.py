from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class ReceiptAnswered(Base):
    """A message whose read receipt the user sent or declined: they are not asked about it again.
    The message itself says so where its server keeps keywords; Gmail keeps none."""

    __tablename__ = "receipt_answered"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    message_id_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    """The Message-ID's SHA-256."""
    sent: Mapped[bool | None] = mapped_column(Boolean)
    """Whether a receipt went; False: declined; None: not known (its delivery was never
    confirmed, or the answer was kept before this)."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ReceiptReturned(Base):
    """A read receipt that came back for one of the user's own messages, as its sender has it
    (``mailroom.mail.returned_receipts``). It outlives the receipt's mail."""

    __tablename__ = "receipt_returned"

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    message_id_hash: Mapped[str] = mapped_column(Text, primary_key=True)
    """The SHA-256 of the Message-ID the receipt is about."""
    sender: Mapped[str] = mapped_column(Text, primary_key=True)
    """The address it came from, lower case."""
    opened: Mapped[bool] = mapped_column(Boolean)
    """It says the message was opened; False: that it was deleted."""
    received: Mapped[datetime] = mapped_column(DateTime(timezone=True))
