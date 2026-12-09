from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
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


class PushCandidate(Base):
    """New mail the user's devices may be told of (``mailroom.push.new_mail``): where the index's
    sync or the rule folders' check found it (or a snooze brought it back), ids only, but for the
    sender, subject and preview of one off the index, which its push shows and the index cannot.
    ``waiting`` while a filter run its arrival woke, or one such a run woke in turn, is still open;
    ``done`` once it was pushed or not, kept until ``arrived_at`` is a day old, so that the same
    message found again (moved by a run, say) is not pushed twice."""

    __tablename__ = "push_candidate"
    __table_args__ = (
        CheckConstraint("state IN ('waiting', 'done')", name="state"),
        Index(
            "ix_app_push_candidate_waiting",
            "user_id",
            "account_id",
            postgresql_where=text("state = 'waiting'"),
        ),
        Index("ix_app_push_candidate_message_id_hash", "user_id", "account_id", "message_id_hash"),
        Index(
            "ix_app_push_candidate_shown",
            "user_id",
            "account_id",
            postgresql_where=text("pushed_ref IS NOT NULL AND cleared_at IS NULL"),
        ),
        Index(
            "ix_app_push_candidate_gm_msgid",
            "user_id",
            "account_id",
            "gm_msgid",
            postgresql_where=text("gm_msgid IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"))
    account_id: Mapped[int] = mapped_column(BigInteger)
    """The account lives in mailroom-core's schema ``core``, keyed by its id there."""
    folder: Mapped[str] = mapped_column(Text)
    """Where it was found, as the server names it; on Gmail All Mail."""
    uid_validity: Mapped[int] = mapped_column(BigInteger)
    uid: Mapped[int] = mapped_column(BigInteger)
    message_id_hash: Mapped[str | None] = mapped_column(Text)
    """The SHA-256 of its Message-ID, to follow it when a run moved it."""
    gm_msgid: Mapped[int | None] = mapped_column(BigInteger)
    """Gmail's ``X-GM-MSGID``."""
    received: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """Its arrival time on the server (INTERNALDATE), which a move keeps: where to look for it."""
    awaited: Mapped[list[int]] = mapped_column(ARRAY(BigInteger), server_default="{}")
    """The filter runs it waits for (``app.filter_run`` ids), besides those they wake."""
    state: Mapped[str] = mapped_column(Text, server_default="waiting")
    arrived_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )
    settled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sender_name: Mapped[str | None] = mapped_column(Text)
    """Off the index only, as settling fetched it: the sender's name, which its push shows."""
    sender_address: Mapped[str | None] = mapped_column(Text)
    subject: Mapped[str | None] = mapped_column(Text)
    preview: Mapped[str | None] = mapped_column(Text)
    """Off the index only: the start of its text (the index's snippet), which its push shows."""
    pushed_ref: Mapped[str | None] = mapped_column(Text)
    """Pushed one by one: the ref it was pushed as, which its notification's tag names
    (``mailroom.push.cleared``)."""
    pushed_folder: Mapped[str | None] = mapped_column(Text)
    """The folder it was pushed from: on Gmail the label folder, the ref naming All Mail."""
    cleared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When its devices were told to close its notification: read, moved or Handled since."""
