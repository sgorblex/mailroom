from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Identity, Index, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class SavedText(Base):
    """A text the user keeps to put in the messages they write (``mailroom.mail.saved_texts``)."""

    __tablename__ = "saved_text"
    __table_args__ = (
        Index("uq_saved_text_user_id_name", "user_id", text("lower(name)"), unique=True),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(Text)
    """What the user picks it by: no two of theirs, whatever the case."""
    html: Mapped[str] = mapped_column(Text)
    """Sanitised as an outgoing message's HTML is, without images."""
    text: Mapped[str] = mapped_column(Text)
    """``html`` as a message's text part has it."""
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
