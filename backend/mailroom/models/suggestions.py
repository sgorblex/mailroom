"""What filter suggestions are learned from, and what they propose
(``docs/requirements/filters.md``, *Suggestions*)."""

from __future__ import annotations

from datetime import datetime
from typing import Final

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Text,
    false,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User

SIGNAL_ACTIONS: Final = ("move", "trash", "junk", "star", "handled")
"""What a triage signal notes was done; ``move`` has its destination."""


class TriageSignal(Base):
    """One message the user's own triage acted on (``mailroom.suggestions.signals``): what was
    done, from where, and what a filter could match it on. Never a subject, a body or a display
    name. No foreign key on the account, which lives in schema ``core``: its removal removes
    them (``mailroom.accounts.app_data``)."""

    __tablename__ = "triage_signal"
    __table_args__ = (
        CheckConstraint(
            "action IN (" + ", ".join(f"'{a}'" for a in SIGNAL_ACTIONS) + ")", name="action"
        ),
        CheckConstraint("(action = 'move') = (destination IS NOT NULL)", name="destination"),
        CheckConstraint("actor IN ('user', 'agent')", name="actor"),
        Index("ix_triage_signal_user_at", "user_id", "at"),
        Index("ix_triage_signal_message", "user_id", "message_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(BigInteger)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    folder: Mapped[str] = mapped_column(Text)
    """The folder acted from, as the server names it (``INBOX`` in capitals)."""
    action: Mapped[str] = mapped_column(Text)
    destination: Mapped[str | None] = mapped_column(Text)
    """A move's folder, as the server names it."""
    sender: Mapped[str] = mapped_column(Text)
    """The first From address, lower case."""
    domain: Mapped[str] = mapped_column(Text)
    list_id: Mapped[str | None] = mapped_column(Text)
    """The List-Id's identifier, lower case, when the mail index held the message."""
    message_id: Mapped[str | None] = mapped_column(Text)
    actor: Mapped[str] = mapped_column(Text)
    undone: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """Taken back: moved back, unstarred, Handled cleared. It counts against what it noted."""
