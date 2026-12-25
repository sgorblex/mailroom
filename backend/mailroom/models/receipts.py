from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Text, func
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
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
