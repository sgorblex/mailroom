"""What filter suggestions are learned from, and what they propose
(``docs/requirements/filters.md``, *Suggestions*)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Final

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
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


class FilterSuggestion(Base):
    """A filter proposed to the user (``mailroom.suggestions.engine``), or one about a filter of
    theirs (``kind`` ``disable``, ``review``). An open one is computed again each time; an
    accepted one stays, with the filter it made or changed."""

    __tablename__ = "filter_suggestion"
    __table_args__ = (
        CheckConstraint("kind IN ('new', 'extend', 'disable', 'review')", name="kind"),
        CheckConstraint("status IN ('open', 'accepted')", name="status"),
        UniqueConstraint("user_id", "fingerprint"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    """None: for all accounts."""
    folder: Mapped[str] = mapped_column(Text)
    """The folder its filter would run on, as the server names it."""
    kind: Mapped[str] = mapped_column(Text)
    filter_id: Mapped[int | None] = mapped_column(BigInteger)
    """The filter an ``extend``, ``disable`` or ``review`` is about, or the one accepting made."""
    keys: Mapped[list[dict[str, str]]] = mapped_column(JSONB)
    """What it matches mail on: ``[{"kind": "list" | "from" | "domain", "value"}]``."""
    action: Mapped[str] = mapped_column(Text)
    """A triage signal's action (``move``, ``trash``...), or ``disable``/``review``."""
    destination: Mapped[str | None] = mapped_column(Text)
    spec: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """The filter spec it proposes (``new``), or the one an ``extend`` makes of the filter's."""
    fingerprint: Mapped[str] = mapped_column(Text)
    agree: Mapped[int] = mapped_column(Integer)
    disagree: Mapped[int] = mapped_column(Integer)
    evidence: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    """The messages it rests on, newest first: ``{"at", "sender", "folder", "message_id"}``."""
    matching_now: Mapped[int] = mapped_column(Integer, server_default="0")
    first_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(Text, server_default="open")
    offered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When the web's toast offered it: once."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SuggestionDismissal(Base):
    """A key the user dismissed for an action (``action`` None: every action, *Never for this
    sender*), or, for a filter's ``disable`` or ``review``, the filter."""

    __tablename__ = "suggestion_dismissal"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    account_id: Mapped[int | None] = mapped_column(BigInteger)
    folder: Mapped[str] = mapped_column(Text)
    key_kind: Mapped[str] = mapped_column(Text)
    """``list``, ``from``, ``domain``, or ``filter`` (the value its id)."""
    key_value: Mapped[str] = mapped_column(Text)
    action: Mapped[str | None] = mapped_column(Text)
    destination: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
