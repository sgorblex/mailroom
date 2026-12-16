from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class Tag(Base):
    """One of the user's tags (``docs/requirements/tags.md``): a coloured label on messages,
    kept on the mail server as ``keyword`` or, on Gmail, ``label``, neither changing once made
    (``mailroom.mail.tags``)."""

    __tablename__ = "tag"
    __table_args__ = (
        Index("uq_tag_user_id_name", "user_id", text("lower(name)"), unique=True),
        Index("uq_tag_user_id_keyword", "user_id", text("lower(keyword)"), unique=True),
        CheckConstraint(
            "colour IN ('gray', 'blue', 'violet', 'green', 'terracotta', 'rose', 'amber', 'teal')",
            name="colour",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(Text)
    colour: Mapped[str] = mapped_column(Text)
    keyword: Mapped[str] = mapped_column(Text)
    label: Mapped[str] = mapped_column(Text)
    position: Mapped[int] = mapped_column(Integer)
    """0, 1, 2… among the user's tags: the order they are listed in."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
