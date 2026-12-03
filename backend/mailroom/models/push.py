from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    LargeBinary,
    SmallInteger,
    String,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base
from mailroom.models.user import User, UserSession


class PushKey(Base):
    """The instance's one VAPID key pair (RFC 8292), which Web Push messages are signed with
    (``mailroom.push.keys``): made once, the first time it is asked for."""

    __tablename__ = "push_key"
    __table_args__ = (
        CheckConstraint("id = 1", name="single"),
        CheckConstraint("octet_length(public_key) = 65", name="public_key"),
    )

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, server_default=text("1"))
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    """The P-256 point, uncompressed: what browsers take as ``applicationServerKey``."""
    private_key_sealed: Mapped[bytes] = mapped_column(LargeBinary)
    """Its private scalar, sealed under ``MAILROOM_SECRETS_KEY`` (``mailroom.push.sealed_key``)."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PushSubscription(Base):
    """A device: one browser's Web Push subscription, made from one signed-in session, which it
    goes with. The endpoint is a capability URL at the browser vendor's push service: never logged
    or answered."""

    __tablename__ = "push_subscription"
    __table_args__ = (
        CheckConstraint("octet_length(p256dh) = 65", name="p256dh"),
        CheckConstraint("octet_length(auth) = 16", name="auth"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey(UserSession.id, ondelete="CASCADE"), index=True
    )
    endpoint: Mapped[str] = mapped_column(String(2048), unique=True)
    p256dh: Mapped[bytes] = mapped_column(LargeBinary)
    """The browser's P-256 public key (RFC 8291), uncompressed."""
    auth: Mapped[bytes] = mapped_column(LargeBinary)
    """The browser's 16-byte authentication secret (RFC 8291)."""
    label: Mapped[str | None] = mapped_column(String(64))
    """The user's name for it; at first the session's browser and system."""
    hide_content: Mapped[bool] = mapped_column(Boolean, server_default=false())
    """Its notifications say only that mail came, never a sender or subject."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When its push service last took a message."""
    last_error: Mapped[str | None] = mapped_column(String(64))
    """A short code for the last refusal (``gone``, ``http_413``): never the endpoint."""
    last_error_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
