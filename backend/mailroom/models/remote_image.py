from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User


class RemoteImageCopy(Base):
    """A remote image of a user's mail fetched as the mail arrived, or waiting to be
    (``mailroom.mail.arrival_images``): the copy the image proxy answers from. It names no message
    and no account, and its URL is kept only while it waits."""

    __tablename__ = "remote_image_copy"
    __table_args__ = (
        CheckConstraint("(url IS NULL) = (due_at IS NULL)", name="waiting"),
        CheckConstraint("(content IS NULL) = (content_type IS NULL)", name="content"),
        Index("ix_remote_image_copy_due_at", "due_at", postgresql_where=text("due_at IS NOT NULL")),
    )

    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), primary_key=True)
    url_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    """The URL's SHA-256."""
    url: Mapped[str | None] = mapped_column(Text)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When to fetch it (again); None: not waiting."""
    attempts: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    """The fetches that failed since it last began to wait."""
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When the last fetch ended, whatever came of it."""
    problem: Mapped[str | None] = mapped_column(Text)
    """Why the last fetch failed (``image_proxy.ImageProblem``); None: it did not."""
    content_type: Mapped[str | None] = mapped_column(Text)
    content: Mapped[bytes | None] = mapped_column(LargeBinary)
    size: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    """What its fetches read, each within a day of the one before, whatever came of them."""
    kept_until: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
