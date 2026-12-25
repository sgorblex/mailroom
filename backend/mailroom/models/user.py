from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Integer,
    String,
    Text,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from mailroom.models.base import Base


class User(Base):
    """A person who signs in. Each user's mail accounts and filters are theirs alone."""

    __tablename__ = "user"
    __table_args__ = (
        CheckConstraint("undo_send_seconds BETWEEN 0 AND 30", name="undo_send_seconds"),
        CheckConstraint(
            "images_on_arrival IN ('off', 'trusted', 'everyone')", name="images_on_arrival"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    # Stored as normalised by ``mailroom.auth.users.normalized_username``: lowercase.
    username: Mapped[str] = mapped_column(String(64), unique=True)
    # None for one who signed up through the identity provider, until an admin sets one.
    password_hash: Mapped[str | None] = mapped_column(String(255))
    is_admin: Mapped[bool] = mapped_column(Boolean, server_default=false())
    # An IANA name, canonical case; None until set, and UTC is used.
    time_zone: Mapped[str | None] = mapped_column(String(64))
    # What "mark all as read" on a folder with subfolders does first: True, them too.
    mark_read_subfolders: Mapped[bool] = mapped_column(Boolean, server_default=true())
    # The mail index's age limit: messages that arrived in the last this many days are indexed;
    # None: no limit of the user's own (``MAILROOM_INDEX_MAX_AGE_DAYS`` still caps it).
    index_max_age_days: Mapped[int | None] = mapped_column(Integer)
    # Whether the web's message lists group messages by conversation.
    conversations: Mapped[bool] = mapped_column(Boolean, server_default=true())
    # Whether the web's *All inboxes* takes in INBOX's subfolders.
    inbox_subfolders: Mapped[bool] = mapped_column(Boolean, server_default=false())
    # Whether the remote images they show load through the image proxy (``mail.image_proxy``) rather
    # than straight from their servers.
    image_proxy: Mapped[bool] = mapped_column(Boolean, server_default=true())
    # Whose remote images are fetched as mail arrives (``auth.users.ImagesOnArrival``), while
    # ``image_proxy`` is on.
    images_on_arrival: Mapped[str] = mapped_column(Text, server_default=text("'trusted'"))
    # The built-in views the web's sidebar shows (``mailroom.mail.saved_views.BUILT_IN``).
    shown_views: Mapped[list[str]] = mapped_column(
        ARRAY(Text), server_default=text("'{all_inboxes}'")
    )
    # How long the web's Send holds a message for an Undo, in seconds; 0 sends at once.
    undo_send_seconds: Mapped[int] = mapped_column(Integer, server_default=text("10"))
    # The Handled marks in the user's order, each account following it keeping the first its server
    # can (``mailroom.accounts.handled``); None for the default.
    handled_order: Mapped[list[str] | None] = mapped_column(ARRAY(Text))
    # The buttons a new-mail notification offers, in order (``auth.users.NOTIFICATION_ACTIONS``).
    notification_actions: Mapped[list[str]] = mapped_column(
        ARRAY(Text), server_default=text("'{archive,read}'")
    )
    # Whether the user's own triage is noted for filter suggestions (``mailroom.suggestions``), and
    # whether an agent's is too.
    learn_from_triage: Mapped[bool] = mapped_column(Boolean, server_default=true())
    learn_from_agents: Mapped[bool] = mapped_column(Boolean, server_default=false())
    # How the web looks, on every device: only the choices made (``mailroom.auth.appearance``).
    appearance: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # When a browser signed in as them last reached the API, to within
    # ``mailroom.auth.sessions.SEEN_EVERY``; unlike their sessions', kept once they end.
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserSession(Base):
    """A signed-in browser. The cookie carries the raw token; only its SHA-256 is stored."""

    __tablename__ = "user_session"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey(User.id, ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    # When it last reached the API, to within ``mailroom.auth.sessions.SEEN_EVERY``.
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    # Browser and system, as ``mailroom.auth.sign_in_client`` names them; None: not recognised.
    device: Mapped[str | None] = mapped_column(String(64))
    # As much of it as the instance's ``session_ip`` let be recorded at sign-in.
    ip: Mapped[str | None] = mapped_column(String(45))
    # The zone its device is in, an IANA name, as the web last told it; None: not told yet.
    time_zone: Mapped[str | None] = mapped_column(String(64))
    # When it did, which it does as the user comes back to it (``last_seen_at`` moves on its own
    # while a tab is open).
    time_zone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
