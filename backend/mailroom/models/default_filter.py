from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User
from mailroom.models.views import SavedView


class DefaultFilter(Base):
    """A folder's or a saved view's default filter: a line of the search syntax (criteria only,
    no ``in:`` or ``account:``) the web client applies whenever that list opens
    (``mailroom.mail.default_filters``). No row: the list shows everything. A folder's row
    follows its folder renamed and goes with it deleted or with its account; a view's goes with
    the view."""

    __tablename__ = "default_filter"
    __table_args__ = (
        UniqueConstraint("user_id", "account_id", "folder"),
        UniqueConstraint("saved_view_id"),
        CheckConstraint(
            "(account_id IS NOT NULL AND folder IS NOT NULL AND saved_view_id IS NULL)"
            " OR (account_id IS NULL AND folder IS NULL AND saved_view_id IS NOT NULL)",
            name="folder_or_view",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    """The account (mailroom-core's id) of a folder's filter."""
    folder: Mapped[str | None] = mapped_column(Text)
    """As the server names it (``INBOX`` in capitals)."""
    saved_view_id: Mapped[int | None] = mapped_column(ForeignKey(SavedView.id, ondelete="CASCADE"))
    query: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
